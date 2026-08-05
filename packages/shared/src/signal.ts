import { z } from 'zod'
import { Severity, SignalKind, SignalSourceId, SignalState } from './enums.js'
import { ComponentScore, Cuid, IsoDateTime } from './primitives.js'

/**
 * The normalized unit. Everything ingested from any source becomes one of these.
 *
 * Note what is absent: `titleLower` and `rawJson` exist as storage columns but are
 * not wire fields. The shadow column is a SQLite search workaround and the raw
 * payload is retained only for dead-letter replay. Neither is a contract concern,
 * so neither leaks to clients.
 */
export const SignalSchema = z.object({
  id: Cuid,
  source: SignalSourceId,
  sourceId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  kind: SignalKind,
  title: z.string().min(1),
  body: z.string().nullable(),
  url: z.url().nullable(),
  state: SignalState,
  author: z.string().nullable(),
  project: z.string().nullable(),
  labels: z.array(z.string()),
  severity: Severity.nullable(),
  /** Lines changed, where the origin system exposes it. Feeds the effort heuristic. */
  diffSize: z.number().int().nonnegative().nullable(),
  dueAt: IsoDateTime.nullable(),
  sourceCreatedAt: IsoDateTime,
  sourceUpdatedAt: IsoDateTime,
  ingestedAt: IsoDateTime,
})
export type Signal = z.infer<typeof SignalSchema>

/**
 * What an adapter's `normalize` produces. The id and ingest timestamp are assigned
 * by the ingest pipeline, not by the adapter, so an adapter cannot invent either.
 */
export const NormalizedSignalSchema = SignalSchema.omit({
  id: true,
  ingestedAt: true,
})
export type NormalizedSignal = z.infer<typeof NormalizedSignalSchema>

/**
 * Human overrides of the derived scoring inputs, stored separately from Signal so
 * that a re-sync from the origin system can never clobber someone's judgment.
 * A null field falls back to the derived value.
 */
export const SignalEstimateSchema = z.object({
  signalId: Cuid,
  businessValue: ComponentScore.nullable(),
  timeCriticality: ComponentScore.nullable(),
  riskReduction: ComponentScore.nullable(),
  effort: ComponentScore.nullable(),
  note: z.string().max(500).nullable(),
  updatedAt: IsoDateTime,
})
export type SignalEstimate = z.infer<typeof SignalEstimateSchema>

/** PATCH body. Every field optional; omitting one leaves it derived. */
export const SignalEstimateInputSchema = z
  .object({
    businessValue: ComponentScore.nullable(),
    timeCriticality: ComponentScore.nullable(),
    riskReduction: ComponentScore.nullable(),
    effort: ComponentScore.nullable(),
    note: z.string().max(500).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, {
    message: 'At least one field must be provided',
  })
export type SignalEstimateInput = z.infer<typeof SignalEstimateInputSchema>

export const SignalFilterSchema = z.object({
  state: SignalState.optional(),
  source: SignalSourceId.optional(),
  kind: SignalKind.optional(),
  q: z.string().min(1).max(200).optional(),
})
export type SignalFilter = z.infer<typeof SignalFilterSchema>
