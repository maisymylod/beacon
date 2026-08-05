import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { loadConfig } from '../config/env.js'
import { createFakeClock, type FakeClock } from '../lib/clock.js'
import { sign } from '../lib/signature.js'
import { createMockSource } from '../sources/mock.js'
import { createWebhookSource } from '../sources/webhook.js'
import type { SignalSource } from '../sources/types.js'
import { createTestDb, type TestDb } from '../test-support/database.js'
import { buildApp } from './app.js'

const SECRET = 'shared-secret'

let ctx: TestDb
let app: FastifyInstance
let clock: FakeClock

const config = loadConfig({
  DATABASE_URL: 'file:./test.db',
  SIGNAL_SOURCES: 'mock,webhook',
  WEBHOOK_SECRET: SECRET,
})

beforeEach(async () => {
  ctx = await createTestDb()
  clock = createFakeClock()

  const sources = new Map<string, SignalSource>([
    ['mock', createMockSource()],
    ['webhook', createWebhookSource({ secret: SECRET, toleranceSeconds: 300 })],
  ])

  app = await buildApp({ db: ctx.db, config, sources, clock })
})

afterEach(async () => {
  await app.close()
  await ctx.cleanup()
})

function signedEvent(body: unknown, deliveryId: string, overrides: Record<string, string> = {}) {
  const rawBody = JSON.stringify(body)
  const timestamp = String(Math.floor(clock.now().getTime() / 1000))

  return {
    method: 'POST' as const,
    url: '/webhooks/webhook',
    payload: rawBody,
    headers: {
      'content-type': 'application/json',
      'x-beacon-signature': sign(rawBody, timestamp, SECRET),
      'x-beacon-timestamp': timestamp,
      'x-beacon-delivery': deliveryId,
      ...overrides,
    },
  }
}

const errorEvent = {
  id: 'evt-1',
  title: 'Checkout error rate climbing',
  message: 'Quote endpoint returning 502.',
  service: 'harbor-api',
  severity: 'critical',
  occurredAt: '2026-08-05T11:00:00.000Z',
  labels: ['customer-impact'],
}

describe('GET /health', () => {
  it('reports database and scoring separately', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' })
    const body = response.json<{ status: string; checks: Record<string, string> }>()

    expect(response.statusCode).toBe(200)
    expect(body.checks.database).toBe('ok')
    // Scoring is not running in this suite, and that must not read as a failure.
    expect(body.checks.scoring).toBe('skipped')
  })
})

describe('POST /webhooks/:source', () => {
  it('accepts a correctly signed delivery', async () => {
    const response = await app.inject(signedEvent(errorEvent, 'd-1'))

    expect(response.statusCode).toBe(202)
    expect(await ctx.db.signal.count()).toBe(1)

    const signal = await ctx.db.signal.findFirstOrThrow()
    expect(signal.kind).toBe('error_event')
    expect(signal.severity).toBe('critical')
    expect(signal.project).toBe('harbor-api')
  })

  it('rejects an unsigned request', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/webhooks/webhook',
      payload: JSON.stringify(errorEvent),
      headers: { 'content-type': 'application/json' },
    })

    expect(response.statusCode).toBe(401)
    expect(await ctx.db.signal.count()).toBe(0)
  })

  it('rejects a tampered body', async () => {
    const request = signedEvent(errorEvent, 'd-1')
    const response = await app.inject({
      ...request,
      payload: JSON.stringify({ ...errorEvent, title: 'Something else entirely' }),
    })

    expect(response.statusCode).toBe(401)
    expect(response.json<{ detail: string }>().detail).toContain('bad_signature')
    expect(await ctx.db.signal.count()).toBe(0)
  })

  it('rejects a replayed request once the timestamp is stale', async () => {
    const request = signedEvent(errorEvent, 'd-1')
    clock.advance(400_000)

    const response = await app.inject(request)
    expect(response.statusCode).toBe(401)
    expect(response.json<{ detail: string }>().detail).toContain('stale_timestamp')
  })

  // Emitters retry on timeout, so the same delivery arrives twice for one incident.
  it('treats a redelivered id as a duplicate without creating a second signal', async () => {
    const first = await app.inject(signedEvent(errorEvent, 'd-1'))
    expect(first.statusCode).toBe(202)

    const second = await app.inject(signedEvent(errorEvent, 'd-1'))
    expect(second.statusCode).toBe(200)
    expect(second.json<{ status: string }>().status).toBe('duplicate')

    expect(await ctx.db.signal.count()).toBe(1)
    expect(await ctx.db.webhookDelivery.count()).toBe(1)
  })

  // Even with a fresh delivery id, the same event must update in place rather than
  // duplicating, because idempotency comes from the payload not the delivery.
  it('updates in place when the same event arrives under a new delivery id', async () => {
    await app.inject(signedEvent(errorEvent, 'd-1'))
    await app.inject(signedEvent({ ...errorEvent, title: 'Updated title' }, 'd-2'))

    expect(await ctx.db.signal.count()).toBe(1)
    const signal = await ctx.db.signal.findFirstOrThrow()
    expect(signal.title).toBe('Updated title')
  })

  it('dead-letters a malformed payload rather than rejecting it silently', async () => {
    const response = await app.inject(signedEvent({ nonsense: true }, 'd-9'))

    expect(response.statusCode).toBe(200)
    expect(response.json<{ status: string }>().status).toBe('dead-lettered')
    expect(await ctx.db.signal.count()).toBe(0)

    const letter = await ctx.db.deadLetter.findFirstOrThrow()
    expect(letter.stage).toBe('normalize')
  })

  it('refuses to poll a push source', async () => {
    const response = await app.inject({ method: 'POST', url: '/sync/webhook' })
    expect(response.statusCode).toBe(400)
  })
})

describe('GET /signals', () => {
  beforeEach(async () => {
    await app.inject({ method: 'POST', url: '/sync/mock' })
  })

  it('lists signals', async () => {
    const response = await app.inject({ method: 'GET', url: '/signals?limit=5' })
    const body = response.json<{ items: unknown[]; nextCursor: string | null }>()

    expect(response.statusCode).toBe(200)
    expect(body.items).toHaveLength(5)
    expect(body.nextCursor).not.toBeNull()
  })

  it('paginates without repeating or skipping', async () => {
    const seen = new Set<string>()
    let cursor: string | null = null
    let pages = 0

    do {
      const url: string = `/signals?limit=7${cursor === null ? '' : `&cursor=${cursor}`}`
      const body = (await app.inject({ method: 'GET', url })).json<{
        items: { id: string }[]
        nextCursor: string | null
      }>()

      for (const item of body.items) {
        expect(seen.has(item.id), `duplicate across pages: ${item.id}`).toBe(false)
        seen.add(item.id)
      }
      cursor = body.nextCursor
      pages += 1
    } while (cursor !== null && pages < 20)

    expect(seen.size).toBe(await ctx.db.signal.count())
  })

  it('filters by state and kind', async () => {
    const closed = (
      await app.inject({ method: 'GET', url: '/signals?state=closed&limit=100' })
    ).json<{
      items: { state: string }[]
    }>()
    expect(closed.items.length).toBeGreaterThan(0)
    expect(closed.items.every((i) => i.state === 'closed')).toBe(true)
  })

  // SQLite has no case-insensitive collation, so this exercises the shadow column.
  it('searches case insensitively', async () => {
    const lower = (await app.inject({ method: 'GET', url: '/signals?q=quote&limit=100' })).json<{
      items: unknown[]
    }>()
    const upper = (await app.inject({ method: 'GET', url: '/signals?q=QUOTE&limit=100' })).json<{
      items: unknown[]
    }>()

    expect(lower.items.length).toBeGreaterThan(0)
    expect(upper.items).toHaveLength(lower.items.length)
  })

  it('rejects an unknown filter value with a validation problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/signals?state=banana' })
    expect(response.statusCode).toBe(422)
    expect(response.json<{ errors: unknown[] }>().errors).toBeDefined()
  })

  it('returns a problem document for a missing signal', async () => {
    const response = await app.inject({ method: 'GET', url: '/signals/does-not-exist' })
    const body = response.json<{ status: number; retryable: boolean }>()

    expect(response.statusCode).toBe(404)
    expect(body.status).toBe(404)
    // The frontend uses this to decide whether offering a retry is honest.
    expect(body.retryable).toBe(false)
  })
})

describe('PATCH /signals/:id/estimates', () => {
  it('records an override and survives a re-sync', async () => {
    await app.inject({ method: 'POST', url: '/sync/mock' })
    const signal = await ctx.db.signal.findFirstOrThrow()

    const response = await app.inject({
      method: 'PATCH',
      url: `/signals/${signal.id}/estimates`,
      payload: { effort: 2, note: 'smaller than it looks' },
    })
    expect(response.statusCode).toBe(200)

    // The whole reason estimates live in their own table.
    await app.inject({ method: 'POST', url: '/sync/mock' })

    const estimate = await ctx.db.signalEstimate.findUniqueOrThrow({
      where: { signalId: signal.id },
    })
    expect(estimate.effort).toBe(2)
    expect(estimate.note).toBe('smaller than it looks')
  })

  it('rejects an empty patch', async () => {
    await app.inject({ method: 'POST', url: '/sync/mock' })
    const signal = await ctx.db.signal.findFirstOrThrow()

    const response = await app.inject({
      method: 'PATCH',
      url: `/signals/${signal.id}/estimates`,
      payload: {},
    })
    expect(response.statusCode).toBe(422)
  })

  it('rejects a component outside the allowed range', async () => {
    await app.inject({ method: 'POST', url: '/sync/mock' })
    const signal = await ctx.db.signal.findFirstOrThrow()

    const response = await app.inject({
      method: 'PATCH',
      url: `/signals/${signal.id}/estimates`,
      payload: { businessValue: 42 },
    })
    expect(response.statusCode).toBe(422)
  })
})

describe('dead letter administration', () => {
  it('lists unresolved letters and replays them', async () => {
    await app.inject(signedEvent({ broken: true }, 'd-1'))

    const listed = (await app.inject({ method: 'GET', url: '/admin/dead-letters' })).json<{
      items: { id: string }[]
    }>()
    expect(listed.items).toHaveLength(1)

    const id = listed.items[0]!.id
    const replay = await app.inject({ method: 'POST', url: `/admin/dead-letters/${id}/replay` })

    expect(replay.statusCode).toBe(200)
    // Still broken, so it stays open rather than being marked resolved.
    expect(replay.json<{ outcome: string }>().outcome).toBe('dead-lettered')
  })

  it('returns 404 for an unknown dead letter', async () => {
    const response = await app.inject({ method: 'POST', url: '/admin/dead-letters/nope/replay' })
    expect(response.statusCode).toBe(404)
  })
})

describe('error handling', () => {
  it('returns a problem document for an unknown route', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' })
    expect(response.statusCode).toBe(404)
    expect(response.json<{ type: string }>().type).toContain('not-found')
  })

  it('rejects a malformed JSON body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/webhooks/webhook',
      payload: '{not json',
      headers: { 'content-type': 'application/json' },
    })
    expect(response.statusCode).toBe(400)
  })
})
