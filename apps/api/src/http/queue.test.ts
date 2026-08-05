import type { ScoreBreakdown, ScoreRequestItem, ScoreResponse } from '@beacon/shared'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { loadConfig } from '../config/env.js'
import { createFakeClock } from '../lib/clock.js'
import type { ScoringClient } from '../scoring/client.js'
import { createMockSource } from '../sources/mock.js'
import type { SignalSource } from '../sources/types.js'
import { createTestDb, type TestDb } from '../test-support/database.js'
import { buildApp } from './app.js'

/**
 * The queue is tested against a stub engine rather than a running Python service.
 *
 * The formula itself has 113 tests on the Python side, including the property
 * tests. What is worth checking here is the wiring: that overrides reach the
 * engine, that ordering and ties are stable, and that an unreachable engine
 * degrades into an honest error rather than an empty board.
 */

let ctx: TestDb
let app: FastifyInstance

const config = loadConfig({ DATABASE_URL: 'file:./test.db', SIGNAL_SOURCES: 'mock' })

/** Scores by title length, which is arbitrary but deterministic and easy to reason about. */
function stubEngine(overrides: Partial<ScoringClient> = {}): ScoringClient {
  return {
    score: (items: ScoreRequestItem[]): Promise<ScoreResponse> =>
      Promise.resolve({
        engineVersion: 'stub',
        results: items.map((item) => ({
          id: item.id,
          score: breakdown(item.override?.effort ?? 3),
        })),
      }),
    compare: () => Promise.resolve({ largestDifferentiator: 'Effort', summary: 'stub' }),
    ...overrides,
  }
}

function breakdown(total: number): ScoreBreakdown {
  return {
    total,
    components: { businessValue: 5, timeCriticality: 5, riskReduction: 5, effort: 3 },
    derived: { costOfDelay: 15, wsjfBase: 5, deadlineMultiplier: 1, daysUntilDue: null },
    contributions: [{ label: 'Business value', value: 5, sharePct: 33.3 }],
    deadlineUplift: 0,
    inputSource: 'derived',
    reasons: ['stub'],
    engineVersion: 'stub',
  }
}

async function build(scoring: ScoringClient): Promise<FastifyInstance> {
  const sources = new Map<string, SignalSource>([['mock', createMockSource()]])
  return buildApp({ db: ctx.db, config, sources, clock: createFakeClock(), scoring })
}

beforeEach(async () => {
  ctx = await createTestDb()
  app = await build(stubEngine())
  await app.inject({ method: 'POST', url: '/sync/mock' })
})

afterEach(async () => {
  await app.close()
  await ctx.cleanup()
})

describe('GET /queue', () => {
  it('returns ranked items with a full breakdown', async () => {
    const response = await app.inject({ method: 'GET', url: '/queue?limit=5' })
    const body = response.json<{ items: { rank: number; score: ScoreBreakdown }[] }>()

    expect(response.statusCode).toBe(200)
    expect(body.items).toHaveLength(5)
    expect(body.items[0]?.rank).toBe(1)
    // The whole point: no opaque numbers.
    expect(body.items[0]?.score.reasons).toBeDefined()
    expect(body.items[0]?.score.contributions.length).toBeGreaterThan(0)
  })

  it('ranks from 1 with no gaps', async () => {
    const body = (await app.inject({ method: 'GET', url: '/queue?limit=10' })).json<{
      items: { rank: number }[]
    }>()
    expect(body.items.map((i) => i.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  // A queue is what to work on next, and finished work is not that.
  it('excludes closed items by default', async () => {
    const body = (await app.inject({ method: 'GET', url: '/queue?limit=100' })).json<{
      items: { signal: { state: string } }[]
    }>()
    expect(body.items.every((i) => i.signal.state === 'open')).toBe(true)
    expect(body.items.length).toBeLessThan(await ctx.db.signal.count())
  })

  it('includes closed items when explicitly asked', async () => {
    const body = (await app.inject({ method: 'GET', url: '/queue?state=closed&limit=100' })).json<{
      items: { signal: { state: string } }[]
    }>()
    expect(body.items.length).toBeGreaterThan(0)
    expect(body.items.every((i) => i.signal.state === 'closed')).toBe(true)
  })

  it('passes human overrides through to the engine', async () => {
    const signal = await ctx.db.signal.findFirstOrThrow({ where: { state: 'open' } })
    await app.inject({
      method: 'PATCH',
      url: `/signals/${signal.id}/estimates`,
      payload: { effort: 9 },
    })

    const body = (await app.inject({ method: 'GET', url: '/queue?limit=100' })).json<{
      items: { signal: { id: string }; score: { total: number } }[]
    }>()

    // The stub scores by the override, so a distinct value proves it arrived.
    const overridden = body.items.find((i) => i.signal.id === signal.id)
    expect(overridden?.score.total).toBe(9)
  })

  // Without a deterministic tie-break the board appears to reshuffle at random
  // between refreshes, which destroys trust in the ordering faster than a wrong
  // score does.
  it('orders identical scores deterministically across repeated requests', async () => {
    const first = (await app.inject({ method: 'GET', url: '/queue?limit=100' })).json<{
      items: { signal: { id: string } }[]
    }>()
    const second = (await app.inject({ method: 'GET', url: '/queue?limit=100' })).json<{
      items: { signal: { id: string } }[]
    }>()

    expect(first.items.map((i) => i.signal.id)).toEqual(second.items.map((i) => i.signal.id))
  })

  it('breaks ties by age before id', async () => {
    const body = (await app.inject({ method: 'GET', url: '/queue?limit=100' })).json<{
      items: { signal: { sourceCreatedAt: string } }[]
    }>()

    const dates = body.items.map((i) => i.signal.sourceCreatedAt)
    // Every score is equal under the stub, so the whole list must be age ordered.
    expect(dates).toEqual([...dates].sort())
  })

  it('returns an empty list rather than erroring when nothing matches', async () => {
    await ctx.db.signal.deleteMany({})
    const response = await app.inject({ method: 'GET', url: '/queue' })

    expect(response.statusCode).toBe(200)
    expect(response.json<{ items: unknown[] }>().items).toEqual([])
  })
})

describe('when the scoring service is unavailable', () => {
  it('reports a retryable upstream error instead of an empty board', async () => {
    await app.close()
    app = await build(
      stubEngine({
        score: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:8000')),
      }),
    )

    const response = await app.inject({ method: 'GET', url: '/queue' })
    const body = response.json<{ status: number; retryable: boolean }>()

    // An empty queue and a broken queue must not look the same to the frontend.
    expect(body.status).toBe(500)
    expect(body.retryable).toBe(true)
  })
})

describe('GET /queue/compare', () => {
  it('explains the difference between two items', async () => {
    const [a, b] = await ctx.db.signal.findMany({ take: 2 })
    const response = await app.inject({
      method: 'GET',
      url: `/queue/compare?a=${a!.id}&b=${b!.id}`,
    })

    expect(response.statusCode).toBe(200)
    const body = response.json<{ largestDifferentiator: string; signalA: { id: string } }>()
    expect(body.largestDifferentiator).toBe('Effort')
    expect(body.signalA.id).toBe(a!.id)
  })

  it('404s when either side does not exist', async () => {
    const a = await ctx.db.signal.findFirstOrThrow()
    const response = await app.inject({ method: 'GET', url: `/queue/compare?a=${a.id}&b=nope` })
    expect(response.statusCode).toBe(404)
  })

  it('requires both ids', async () => {
    const response = await app.inject({ method: 'GET', url: '/queue/compare?a=only-one' })
    expect(response.statusCode).toBe(422)
  })
})
