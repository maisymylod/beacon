import { z } from 'zod'
import { ScoreInputSource, Severity, SignalKind, SignalState } from './enums.js'
import { ComponentScore, Cuid, IsoDateTime } from './primitives.js'
import { SignalSchema } from './signal.js'

export const ScoreComponentsSchema = z.object({
  businessValue: ComponentScore,
  timeCriticality: ComponentScore,
  riskReduction: ComponentScore,
  effort: ComponentScore,
})
export type ScoreComponents = z.infer<typeof ScoreComponentsSchema>

export const ScoreDerivedSchema = z.object({
  costOfDelay: z.number(),
  wsjfBase: z.number(),
  deadlineMultiplier: z.number(),
  /** Negative when overdue. Null when the signal carries no due date. */
  daysUntilDue: z.number().nullable(),
})
export type ScoreDerived = z.infer<typeof ScoreDerivedSchema>

export const ScoreContributionSchema = z.object({
  label: z.string(),
  value: z.number(),
  sharePct: z.number(),
})
export type ScoreContribution = z.infer<typeof ScoreContributionSchema>

/**
 * An opaque number is worthless, because the first time someone disagrees with the
 * ordering the score gets ignored forever. Every scored item carries its own
 * derivation so a reader can see exactly which term to argue with.
 */
export const ScoreBreakdownSchema = z.object({
  total: z.number(),
  components: ScoreComponentsSchema,
  derived: ScoreDerivedSchema,
  contributions: z.array(ScoreContributionSchema),
  /** Absolute points added by the deadline term: total minus wsjfBase. */
  deadlineUplift: z.number(),
  inputSource: ScoreInputSource,
  reasons: z.array(z.string()),
  engineVersion: z.string(),
})
export type ScoreBreakdown = z.infer<typeof ScoreBreakdownSchema>

export const ScoredSignalSchema = z.object({
  signal: SignalSchema,
  score: ScoreBreakdownSchema,
  rank: z.number().int().positive(),
})
export type ScoredSignal = z.infer<typeof ScoredSignalSchema>

/**
 * What the scoring service needs about a signal. Deliberately narrower than Signal:
 * the engine has no business seeing bodies, URLs, or authors, and keeping the input
 * minimal keeps the derivation rules honest.
 */
export const ScoreRequestItemSchema = z.object({
  id: Cuid,
  kind: SignalKind,
  state: SignalState,
  labels: z.array(z.string()),
  severity: Severity.nullable(),
  dueAt: IsoDateTime.nullable(),
  sourceCreatedAt: IsoDateTime,
  sourceUpdatedAt: IsoDateTime,
  /** Lines changed, where the source exposes it. Feeds the effort heuristic. */
  diffSize: z.number().int().nonnegative().nullable(),
  override: ScoreComponentsSchema.partial().nullable(),
})
export type ScoreRequestItem = z.infer<typeof ScoreRequestItemSchema>

/**
 * `now` is an explicit input rather than read from the system clock inside the
 * engine. Deadline decay is time dependent, so injecting the clock is what makes
 * the scoring tests deterministic instead of flaky at midnight.
 */
export const ScoreRequestSchema = z.object({
  items: z.array(ScoreRequestItemSchema).max(1000),
  now: IsoDateTime.optional(),
})
export type ScoreRequest = z.infer<typeof ScoreRequestSchema>

export const ScoreResultSchema = z.object({
  id: Cuid,
  score: ScoreBreakdownSchema,
})
export type ScoreResult = z.infer<typeof ScoreResultSchema>

export const ScoreResponseSchema = z.object({
  engineVersion: z.string(),
  results: z.array(ScoreResultSchema),
})
export type ScoreResponse = z.infer<typeof ScoreResponseSchema>

export const ScoreDeltaSchema = z.object({
  label: z.string(),
  a: z.number(),
  b: z.number(),
  delta: z.number(),
})
export type ScoreDelta = z.infer<typeof ScoreDeltaSchema>

/** Powers "why does this outrank that" in the triage board. */
export const ScoreComparisonSchema = z.object({
  a: ScoredSignalSchema,
  b: ScoredSignalSchema,
  deltas: z.array(ScoreDeltaSchema),
  largestDifferentiator: z.string(),
  summary: z.string(),
})
export type ScoreComparison = z.infer<typeof ScoreComparisonSchema>
