import { z } from 'zod'
import { ClaimVerdict, EvalMode, PromptVersion } from './enums.js'
import { Cuid, IsoDateTime } from './primitives.js'

export const ReadabilityMetricSchema = z.object({
  /** Flesch-Kincaid grade level. Target <= 9. */
  fkGrade: z.number(),
  sentenceCount: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative(),
  syllableCount: z.number().int().nonnegative(),
  /** Tokens masked before scoring, so naming a service does not inflate the grade. */
  maskedTokens: z.array(z.string()),
})
export type ReadabilityMetric = z.infer<typeof ReadabilityMetricSchema>

/**
 * "4.1%" is not actionable. "idempotent x3, backpressure x2" is, so the hits are
 * reported alongside the density.
 */
export const JargonMetricSchema = z.object({
  density: z.number(),
  totalTokens: z.number().int().nonnegative(),
  hits: z.array(z.object({ term: z.string(), count: z.number().int().positive() })),
})
export type JargonMetric = z.infer<typeof JargonMetricSchema>

export const ClaimTraceSchema = z.object({
  claim: z.string(),
  verdict: ClaimVerdict,
  signalIds: z.array(Cuid),
  note: z.string().nullable(),
})
export type ClaimTrace = z.infer<typeof ClaimTraceSchema>

/**
 * Faithfulness is deliberately two numbers that are never blended into one.
 *
 * The deterministic layer does exact matching of every number, date, id and entity
 * name against the source signals. No model is involved, so it cannot itself
 * hallucinate, and it catches the most damaging failure mode: confidently wrong
 * specifics.
 *
 * The claim layer uses a model and is labelled as model-assisted everywhere it is
 * reported. Averaging the two would hide which one moved between prompt versions.
 */
export const FaithfulnessMetricSchema = z.object({
  deterministic: z.object({
    score: z.number().min(0).max(1),
    checkedTokens: z.number().int().nonnegative(),
    ungroundedTokens: z.array(z.string()),
  }),
  claimLevel: z
    .object({
      score: z.number().min(0).max(1),
      claims: z.array(ClaimTraceSchema),
      modelAssisted: z.literal(true),
    })
    .nullable(),
})
export type FaithfulnessMetric = z.infer<typeof FaithfulnessMetricSchema>

export const JudgeScoreSchema = z.object({
  tone: z.number().min(1).max(5),
  usefulness: z.number().min(1).max(5),
  rationale: z.string(),
})
export type JudgeScore = z.infer<typeof JudgeScoreSchema>

export const EvalCaseSchema = z.object({
  id: Cuid,
  evalRunId: Cuid,
  scenarioId: z.string(),
  readability: ReadabilityMetricSchema,
  jargon: JargonMetricSchema,
  faithfulness: FaithfulnessMetricSchema,
  /** Reported but never CI-gating. See ADR-003. */
  judge: JudgeScoreSchema.nullable(),
  passed: z.boolean(),
  failures: z.array(z.string()),
})
export type EvalCase = z.infer<typeof EvalCaseSchema>

export const EvalSummarySchema = z.object({
  scenarioCount: z.number().int().nonnegative(),
  passRate: z.number().min(0).max(1),
  meanFkGrade: z.number(),
  meanJargonDensity: z.number(),
  meanFaithfulnessDeterministic: z.number(),
  meanFaithfulnessClaimLevel: z.number().nullable(),
  meanJudgeTone: z.number().nullable(),
  meanJudgeUsefulness: z.number().nullable(),
})
export type EvalSummary = z.infer<typeof EvalSummarySchema>

export const EvalRunSchema = z.object({
  id: Cuid,
  promptVersion: PromptVersion,
  model: z.string(),
  mode: EvalMode,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime.nullable(),
  summary: EvalSummarySchema,
  cases: z.array(EvalCaseSchema),
})
export type EvalRun = z.infer<typeof EvalRunSchema>

/** Thresholds that gate. The judge is absent from this list on purpose. */
export const EVAL_THRESHOLDS = {
  maxFkGrade: 9,
  maxJargonDensity: 0.03,
  minFaithfulnessDeterministic: 1.0,
} as const
