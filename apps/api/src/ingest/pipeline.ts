import {
  NormalizedSignalSchema,
  type DeadLetterStage,
  type NormalizedSignal,
  type SignalSourceId,
} from '@beacon/shared'

import type { Db } from '../db/client.js'
import { serializeJsonColumn } from '../db/json.js'
import type { Clock } from '../lib/clock.js'
import { systemClock } from '../lib/clock.js'
import type { RawSignal, SignalSource, SyncContext } from '../sources/types.js'

/**
 * The ingest pipeline. Every source runs through this, pull or push.
 *
 * Two invariants hold regardless of source:
 *
 * Ingest is idempotent. Persistence is an upsert keyed on an idempotency key the
 * adapter derives from stable origin fields, so a redelivered webhook or a re-run
 * sync updates in place rather than duplicating.
 *
 * Nothing is dropped silently. A failure at any stage writes a DeadLetter row
 * carrying the original payload and the error, so a bad payload is visible and
 * replayable once the bug behind it is fixed. The alternative, logging and moving
 * on, means the first anyone knows of a broken integration is a stakeholder asking
 * why something is missing.
 */

export type IngestResult = {
  seen: number
  ingested: number
  skipped: number
  deadLettered: number
}

export type IngestDeps = {
  db: Db
  clock?: Clock
  log?: (message: string, detail?: Record<string, unknown>) => void
}

/** Pages a pull source to exhaustion, committing the cursor after each page. */
export async function runSync(source: SignalSource, deps: IngestDeps): Promise<IngestResult> {
  if (source.mode !== 'pull' || source.fetchPage === undefined) {
    throw new Error(`Source ${source.id} is not a pull source`)
  }

  const clock = deps.clock ?? systemClock
  const log = deps.log ?? (() => undefined)
  const ctx: SyncContext = { clock, log }

  const run = await deps.db.syncRun.create({
    data: { source: source.id, status: 'running', startedAt: clock.now() },
  })

  const totals: IngestResult = { seen: 0, ingested: 0, skipped: 0, deadLettered: 0 }
  let cursor: string | null = null

  try {
    for (;;) {
      const page = await source.fetchPage(cursor, ctx)
      totals.seen += page.items.length

      for (const item of page.items) {
        const outcome = await ingestOne(source, item, deps)
        if (outcome === 'ingested') totals.ingested += 1
        else if (outcome === 'dead-lettered') totals.deadLettered += 1
        else totals.skipped += 1
      }

      cursor = page.nextCursor

      // The cursor is committed after the page it describes is fully ingested. A
      // process killed here resumes at the next page rather than replaying this one
      // or, worse, skipping it.
      await deps.db.syncRun.update({
        where: { id: run.id },
        data: {
          cursor,
          itemsSeen: totals.seen,
          itemsIngested: totals.ingested,
          itemsSkipped: totals.skipped,
        },
      })

      if (cursor === null) break
    }

    await deps.db.syncRun.update({
      where: { id: run.id },
      data: {
        status: totals.deadLettered > 0 ? 'partial' : 'succeeded',
        finishedAt: clock.now(),
      },
    })
  } catch (error) {
    // A failure here is the sync itself failing, not one bad item. The cursor
    // already committed stays, so a retry resumes rather than starting over.
    await deps.db.syncRun.update({
      where: { id: run.id },
      data: {
        status: 'failed',
        finishedAt: clock.now(),
        error: describe(error),
      },
    })
    throw error
  }

  return totals
}

export type IngestOutcome = 'ingested' | 'dead-lettered'

/** Normalises and persists a single raw item, dead-lettering rather than throwing. */
export async function ingestOne(
  source: SignalSource,
  raw: RawSignal,
  deps: IngestDeps,
): Promise<IngestOutcome> {
  const clock = deps.clock ?? systemClock

  let normalized: NormalizedSignal
  try {
    const candidate = source.normalize(raw)
    // The adapter's output is validated against the shared contract before it
    // reaches the database. An adapter is the least trustworthy code in the system,
    // because its input is someone else's API.
    normalized = NormalizedSignalSchema.parse(candidate)
  } catch (error) {
    await deadLetter(deps.db, source.id, 'normalize', raw.payload, error, clock)
    return 'dead-lettered'
  }

  try {
    await persist(deps.db, normalized, raw.payload, clock)
    return 'ingested'
  } catch (error) {
    await deadLetter(deps.db, source.id, 'persist', raw.payload, error, clock)
    return 'dead-lettered'
  }
}

export async function persist(
  db: Db,
  signal: NormalizedSignal,
  rawPayload: unknown,
  clock: Clock,
): Promise<void> {
  const data = {
    source: signal.source,
    sourceId: signal.sourceId,
    idempotencyKey: signal.idempotencyKey,
    kind: signal.kind,
    title: signal.title,
    titleLower: signal.title.toLowerCase(),
    body: signal.body,
    url: signal.url,
    state: signal.state,
    author: signal.author,
    project: signal.project,
    labelsJson: serializeJsonColumn(signal.labels),
    severity: signal.severity,
    diffSize: signal.diffSize,
    dueAt: signal.dueAt === null ? null : new Date(signal.dueAt),
    sourceCreatedAt: new Date(signal.sourceCreatedAt),
    sourceUpdatedAt: new Date(signal.sourceUpdatedAt),
    ingestedAt: clock.now(),
    rawJson: serializeJsonColumn(rawPayload),
  }

  await db.signal.upsert({
    where: { idempotencyKey: signal.idempotencyKey },
    create: data,
    update: data,
  })
}

export async function deadLetter(
  db: Db,
  source: SignalSourceId,
  stage: DeadLetterStage,
  payload: unknown,
  error: unknown,
  clock: Clock,
): Promise<void> {
  await db.deadLetter.create({
    data: {
      source,
      stage,
      payloadJson: serializeJsonColumn(payload),
      error: describe(error),
      attempts: 1,
      lastAttemptAt: clock.now(),
    },
  })
}

/**
 * Re-runs the pipeline for a dead-lettered payload.
 *
 * The row is marked resolved only on success. A failed replay increments the
 * attempt count and leaves the row open, so repeated failures are visible as such
 * rather than looking like a fresh problem each time.
 */
export async function replayDeadLetter(
  id: string,
  source: SignalSource,
  deps: IngestDeps,
): Promise<IngestOutcome> {
  const clock = deps.clock ?? systemClock
  const row = await deps.db.deadLetter.findUniqueOrThrow({ where: { id } })

  const payload: unknown = JSON.parse(row.payloadJson)
  const outcome = await ingestOne(source, { payload }, deps)

  if (outcome === 'ingested') {
    await deps.db.deadLetter.update({
      where: { id },
      data: { resolvedAt: clock.now(), attempts: { increment: 1 } },
    })
  } else {
    await deps.db.deadLetter.update({
      where: { id },
      data: { attempts: { increment: 1 }, lastAttemptAt: clock.now() },
    })
  }

  return outcome
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}
