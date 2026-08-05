import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createFakeClock } from '../lib/clock.js'
import { createMockSource } from '../sources/mock.js'
import { SEED_SIGNALS } from '../db/seed-data.js'
import { createTestDb, type TestDb } from '../test-support/database.js'
import type { RawSignal, SignalSource } from '../sources/types.js'
import { ingestOne, replayDeadLetter, runSync } from './pipeline.js'

let ctx: TestDb

beforeEach(async () => {
  ctx = await createTestDb()
})

afterEach(async () => {
  await ctx.cleanup()
})

const deps = () => ({ db: ctx.db, clock: createFakeClock() })

describe('runSync', () => {
  it('pages through the whole source', async () => {
    const result = await runSync(createMockSource(), deps())

    expect(result.seen).toBe(SEED_SIGNALS.length)
    expect(result.ingested).toBe(SEED_SIGNALS.length)
    expect(result.deadLettered).toBe(0)
    expect(await ctx.db.signal.count()).toBe(SEED_SIGNALS.length)
  })

  // The property the whole pipeline rests on. A re-run after a partial failure, or
  // a scheduled sync overlapping a manual one, must not duplicate anything.
  it('is idempotent across repeated syncs', async () => {
    await runSync(createMockSource(), deps())
    await runSync(createMockSource(), deps())

    expect(await ctx.db.signal.count()).toBe(SEED_SIGNALS.length)
  })

  it('records a completed run with a null cursor', async () => {
    await runSync(createMockSource(), deps())
    const run = await ctx.db.syncRun.findFirstOrThrow()

    expect(run.status).toBe('succeeded')
    expect(run.cursor).toBeNull()
    expect(run.itemsIngested).toBe(SEED_SIGNALS.length)
    expect(run.finishedAt).not.toBeNull()
  })

  // The cursor is what makes an interrupted sync resumable. If it were committed
  // before the page were ingested, a crash would skip a page silently.
  it('commits the cursor only after the page it describes is ingested', async () => {
    const source = createMockSource()
    const observed: (string | null)[] = []

    const failing: SignalSource = {
      ...source,
      async fetchPage(cursor, syncCtx) {
        observed.push(cursor)
        if (observed.length === 3) throw new Error('connection reset')
        return source.fetchPage!(cursor, syncCtx)
      },
    }

    await expect(runSync(failing, deps())).rejects.toThrow('connection reset')

    const run = await ctx.db.syncRun.findFirstOrThrow()
    expect(run.status).toBe('failed')
    // Two pages of ten completed before the third throw.
    expect(run.cursor).toBe('20')
    expect(await ctx.db.signal.count()).toBe(20)
  })

  it('resumes from the committed cursor rather than restarting', async () => {
    const source = createMockSource()
    const seenCursors: (string | null)[] = []

    const resuming: SignalSource = {
      ...source,
      async fetchPage(cursor, syncCtx) {
        seenCursors.push(cursor)
        return source.fetchPage!(cursor, syncCtx)
      },
    }

    await runSync(resuming, deps())
    expect(seenCursors).toEqual([null, '10', '20'])
  })

  it('rejects a push source', async () => {
    const push: SignalSource = {
      id: 'webhook',
      mode: 'push',
      idempotencyKey: () => 'k',
      normalize: () => {
        throw new Error('unused')
      },
    }
    await expect(runSync(push, deps())).rejects.toThrow(/not a pull source/)
  })
})

describe('dead lettering', () => {
  const brokenSource: SignalSource = {
    id: 'mock',
    mode: 'pull',
    fetchPage: () => Promise.resolve({ items: [{ payload: { nope: true } }], nextCursor: null }),
    idempotencyKey: () => 'mock:broken',
    normalize: () => {
      throw new Error('payload has no title')
    },
  }

  it('captures a normalisation failure instead of dropping it', async () => {
    const result = await runSync(brokenSource, deps())

    expect(result.deadLettered).toBe(1)
    expect(await ctx.db.signal.count()).toBe(0)

    const letter = await ctx.db.deadLetter.findFirstOrThrow()
    expect(letter.stage).toBe('normalize')
    expect(letter.error).toContain('payload has no title')
    // The original payload is retained so the item can be replayed once fixed.
    expect(JSON.parse(letter.payloadJson)).toEqual({ nope: true })
  })

  it('marks a run partial when some items failed but the sync completed', async () => {
    await runSync(brokenSource, deps())
    const run = await ctx.db.syncRun.findFirstOrThrow()
    expect(run.status).toBe('partial')
  })

  it('rejects an adapter whose output violates the shared contract', async () => {
    // An adapter's input is someone else's API, so its output is validated rather
    // than trusted. Here it invents an unknown kind.
    const liar: SignalSource = {
      ...brokenSource,
      normalize: () =>
        ({
          source: 'mock',
          sourceId: 'x',
          idempotencyKey: 'mock:x',
          kind: 'discussion',
          title: 'Nope',
          body: null,
          url: null,
          state: 'open',
          author: null,
          project: null,
          labels: [],
          severity: null,
          diffSize: null,
          dueAt: null,
          sourceCreatedAt: '2026-08-01T00:00:00.000Z',
          sourceUpdatedAt: '2026-08-01T00:00:00.000Z',
        }) as never,
    }

    const result = await runSync(liar, deps())
    expect(result.deadLettered).toBe(1)
    expect(await ctx.db.signal.count()).toBe(0)
  })

  it('replays a dead letter successfully once the payload is valid', async () => {
    const source = createMockSource()
    const bad: RawSignal = { payload: { not: 'a signal' } }

    const outcome = await ingestOne(source, bad, deps())
    expect(outcome).toBe('dead-lettered')

    const letter = await ctx.db.deadLetter.findFirstOrThrow()

    // Rewrite the stored payload to a valid one, standing in for the fix that
    // would normally happen in the adapter.
    await ctx.db.deadLetter.update({
      where: { id: letter.id },
      data: { payloadJson: JSON.stringify(SEED_SIGNALS[0]) },
    })

    const replayed = await replayDeadLetter(letter.id, source, deps())
    expect(replayed).toBe('ingested')

    const resolved = await ctx.db.deadLetter.findUniqueOrThrow({ where: { id: letter.id } })
    expect(resolved.resolvedAt).not.toBeNull()
    expect(resolved.attempts).toBe(2)
    expect(await ctx.db.signal.count()).toBe(1)
  })

  it('leaves a dead letter open when the replay fails again', async () => {
    const source = createMockSource()
    await ingestOne(source, { payload: { still: 'broken' } }, deps())
    const letter = await ctx.db.deadLetter.findFirstOrThrow()

    const replayed = await replayDeadLetter(letter.id, source, deps())
    expect(replayed).toBe('dead-lettered')

    const after = await ctx.db.deadLetter.findUniqueOrThrow({ where: { id: letter.id } })
    // Still open, with the attempt count rising, so a persistent failure looks
    // persistent rather than new each time.
    expect(after.resolvedAt).toBeNull()
    expect(after.attempts).toBe(2)
  })
})
