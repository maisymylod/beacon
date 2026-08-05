import { z } from 'zod'
import { DeadLetterStage, SignalSourceId, SyncStatus } from './enums.js'
import { Cuid, IsoDateTime } from './primitives.js'

/**
 * The persisted cursor is what makes an interrupted sync resumable. Without it a
 * killed sync either restarts from zero or silently skips a page.
 */
export const SyncRunSchema = z.object({
  id: Cuid,
  source: SignalSourceId,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
  status: SyncStatus,
  cursor: z.string().nullable(),
  itemsSeen: z.number().int().nonnegative(),
  itemsIngested: z.number().int().nonnegative(),
  itemsSkipped: z.number().int().nonnegative(),
  error: z.string().nullable(),
})
export type SyncRun = z.infer<typeof SyncRunSchema>

/**
 * Existence of a row is what makes redelivery a no-op. Push sources retry
 * aggressively and a duplicate delivery must never produce a duplicate signal.
 */
export const WebhookDeliverySchema = z.object({
  id: Cuid,
  deliveryId: z.string().min(1),
  source: SignalSourceId,
  receivedAt: IsoDateTime,
  signatureValid: z.boolean(),
  outcome: z.string(),
})
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>

/**
 * Nothing is silently dropped. Every failure keeps the original payload so the
 * pipeline can be re-run against it once the underlying bug is fixed.
 */
export const DeadLetterSchema = z.object({
  id: Cuid,
  source: SignalSourceId,
  stage: DeadLetterStage,
  payloadJson: z.string(),
  error: z.string(),
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: IsoDateTime,
  resolvedAt: IsoDateTime.nullable(),
})
export type DeadLetter = z.infer<typeof DeadLetterSchema>

export const VerificationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), deliveryId: z.string().min(1) }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['bad_signature', 'stale_timestamp', 'malformed', 'missing_secret']),
  }),
])
export type VerificationResult = z.infer<typeof VerificationResultSchema>
