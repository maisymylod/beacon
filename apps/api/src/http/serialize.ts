import type { DeadLetter, Signal, SyncRun } from '@beacon/shared'
import {
  SignalKind,
  SignalSourceId,
  SignalState,
  Severity,
  DeadLetterStage,
  SyncStatus,
} from '@beacon/shared'

import { parseStringArrayColumn } from '../db/json.js'
import type {
  DeadLetter as DeadLetterRow,
  Signal as SignalRow,
  SyncRun as SyncRunRow,
} from '../generated/prisma/client.js'

/**
 * Row to wire conversion.
 *
 * SQLite stores enum-like values as TEXT, so this is the point where the database's
 * looseness is converted back into the shared contract's strictness. The unions are
 * parsed rather than cast: a value that should be impossible fails here with a
 * readable message instead of flowing out to a client that trusts the type.
 *
 * Storage-only columns stop here too. `titleLower` is a search workaround and
 * `rawJson` exists solely for dead-letter replay, so neither is a client concern.
 */

export function toSignal(row: SignalRow): Signal {
  return {
    id: row.id,
    source: SignalSourceId.parse(row.source),
    sourceId: row.sourceId,
    idempotencyKey: row.idempotencyKey,
    kind: SignalKind.parse(row.kind),
    title: row.title,
    body: row.body,
    url: row.url,
    state: SignalState.parse(row.state),
    author: row.author,
    project: row.project,
    labels: parseStringArrayColumn('labelsJson', row.labelsJson),
    severity: row.severity === null ? null : Severity.parse(row.severity),
    diffSize: row.diffSize,
    dueAt: row.dueAt?.toISOString() ?? null,
    sourceCreatedAt: row.sourceCreatedAt.toISOString(),
    sourceUpdatedAt: row.sourceUpdatedAt.toISOString(),
    ingestedAt: row.ingestedAt.toISOString(),
  }
}

export function toSyncRun(row: SyncRunRow): SyncRun {
  return {
    id: row.id,
    source: SignalSourceId.parse(row.source),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    status: SyncStatus.parse(row.status),
    cursor: row.cursor,
    itemsSeen: row.itemsSeen,
    itemsIngested: row.itemsIngested,
    itemsSkipped: row.itemsSkipped,
    error: row.error,
  }
}

export function toDeadLetter(row: DeadLetterRow): DeadLetter {
  return {
    id: row.id,
    source: SignalSourceId.parse(row.source),
    stage: DeadLetterStage.parse(row.stage),
    payloadJson: row.payloadJson,
    error: row.error,
    attempts: row.attempts,
    lastAttemptAt: row.lastAttemptAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  }
}
