import type { NormalizedSignal } from '@beacon/shared'

import { SEED_SIGNALS, type SeedSignal } from '../db/seed-data.js'
import type { Page, RawSignal, SignalSource, SyncContext } from './types.js'
import { NormalizeError } from './types.js'

/**
 * The mock source, which is what makes a zero-key install a real install rather
 * than an empty shell.
 *
 * It is not a stub that returns a canned array. It pages like a real source,
 * honours the cursor, and derives idempotency keys the same way the real adapters
 * do, so the pipeline exercised by `pnpm seed` is the pipeline that runs against
 * GitHub. A bug in cursor handling or idempotency shows up here too.
 */

const PAGE_SIZE = 10
const MS_PER_DAY = 86_400_000

export function mockIdempotencyKeyFor(sourceId: string): string {
  return `mock:${sourceId}`
}

function isSeedSignal(value: unknown): value is SeedSignal {
  return typeof value === 'object' && value !== null && 'sourceId' in value && 'kind' in value
}

export function createMockSource(): SignalSource {
  return {
    id: 'mock',
    mode: 'pull',

    fetchPage(cursor: string | null, ctx: SyncContext): Promise<Page<RawSignal>> {
      const offset = cursor === null ? 0 : Number.parseInt(cursor, 10)
      if (!Number.isInteger(offset) || offset < 0) {
        return Promise.reject(new Error(`Invalid cursor: ${String(cursor)}`))
      }

      const slice = SEED_SIGNALS.slice(offset, offset + PAGE_SIZE)
      const nextOffset = offset + slice.length
      ctx.log('mock page fetched', { offset, count: slice.length })

      return Promise.resolve({
        items: slice.map((payload) => ({ payload })),
        nextCursor: nextOffset >= SEED_SIGNALS.length ? null : String(nextOffset),
      })
    },

    idempotencyKey(raw: RawSignal): string {
      if (!isSeedSignal(raw.payload)) throw new NormalizeError('Not a mock signal payload')
      return mockIdempotencyKeyFor(raw.payload.sourceId)
    },

    normalize(raw: RawSignal): NormalizedSignal {
      if (!isSeedSignal(raw.payload)) throw new NormalizeError('Not a mock signal payload')
      const spec = raw.payload
      const now = Date.now()

      const offsetDays = (days: number): string => new Date(now + days * MS_PER_DAY).toISOString()

      return {
        source: 'mock',
        sourceId: spec.sourceId,
        idempotencyKey: mockIdempotencyKeyFor(spec.sourceId),
        kind: spec.kind,
        title: spec.title,
        body: spec.body,
        url: `https://example.invalid/${spec.project}/${encodeURIComponent(spec.sourceId)}`,
        state: spec.state,
        author: spec.author,
        project: spec.project,
        labels: spec.labels,
        severity: spec.severity,
        diffSize: spec.diffSize,
        dueAt: spec.dueInDays === null ? null : offsetDays(spec.dueInDays),
        sourceCreatedAt: offsetDays(-spec.createdDaysAgo),
        sourceUpdatedAt: offsetDays(-spec.updatedDaysAgo),
      }
    },
  }
}
