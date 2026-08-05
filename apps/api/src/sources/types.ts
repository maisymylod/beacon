import type { NormalizedSignal, SignalSourceId, VerificationResult } from '@beacon/shared'

import type { Clock } from '../lib/clock.js'

/**
 * A raw item as the origin system returned it, before normalisation.
 *
 * Deliberately `unknown` rather than a union of every source's payload shape. The
 * adapter is the only thing that knows how to read its own payloads, and typing
 * this loosely at the interface keeps every source's parsing inside that source.
 */
export type RawSignal = { readonly payload: unknown }

export type Page<T> = {
  items: T[]
  /** Null when the source has no further pages. */
  nextCursor: string | null
}

export type SyncContext = {
  clock: Clock
  /** Emitted for observability. Adapters do not log directly. */
  log: (message: string, detail?: Record<string, unknown>) => void
}

export type IncomingRequest = {
  rawBody: string
  headers: Record<string, string | undefined>
}

/**
 * The contract every signal source implements.
 *
 * Pull sources page through a remote API. Push sources receive deliveries and must
 * verify them. Nothing else in the pipeline knows the difference: ingest, scoring,
 * idempotency, and dead-lettering are identical either way.
 *
 * Adding a fourth source is this interface plus one line in the registry.
 */
export type SignalSource = {
  readonly id: SignalSourceId
  readonly mode: 'pull' | 'push'

  /** Pull sources only. */
  fetchPage?(cursor: string | null, ctx: SyncContext): Promise<Page<RawSignal>>

  /** Push sources only. Rejects anything unsigned, mis-signed, or replayed. */
  verify?(req: IncomingRequest, ctx: SyncContext): VerificationResult

  /**
   * Derived from stable fields of the origin payload, never from ingest time.
   * A key that varies per delivery would make every redelivery a new row, which
   * is the whole failure idempotency exists to prevent.
   */
  idempotencyKey(raw: RawSignal): string

  normalize(raw: RawSignal): NormalizedSignal
}

export class NormalizeError extends Error {
  override readonly name = 'NormalizeError'
}
