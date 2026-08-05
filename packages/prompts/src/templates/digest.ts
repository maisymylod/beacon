import { DigestSectionKey } from '@beacon/shared'
import { z } from 'zod'

import { defineTemplate, type Template } from '../template.js'

/**
 * The weekly digest prompt, in three versions.
 *
 * The hypotheses behind each revision are stated here and the measured results
 * live in CHANGELOG.md. The point of keeping all three is that a claim like "the
 * prompt got better" is only meaningful against the version it beat.
 */

export const DigestSignalSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  project: z.string().nullable(),
  severity: z.string().nullable(),
  state: z.string(),
  labels: z.array(z.string()),
  dueAt: z.string().nullable(),
  daysOverdue: z.number().nullable(),
  score: z.number(),
})
export type DigestSignal = z.infer<typeof DigestSignalSchema>

export const DigestInputSchema = z.object({
  periodStart: z.string(),
  periodEnd: z.string(),
  signals: z.array(DigestSignalSchema),
})
export type DigestInput = z.infer<typeof DigestInputSchema>

const SECTIONS = DigestSectionKey.options

const SECTION_GUIDE = `
- what_shipped: work that was completed or merged in the period.
- what_broke: incidents, regressions, and customer-visible failures.
- needs_decision: items blocked on a choice somebody has to make.
- at_risk: work with a deadline that is close or already missed.
`.trim()

function renderSignals(signals: DigestInput['signals']): string {
  return JSON.stringify(signals, null, 2)
}

/**
 * v1: the baseline.
 *
 * A direct instruction with no structure, no reading-level target, and no
 * grounding requirement. Expected weaknesses: too long, jargon passes through
 * untranslated, and the model invents connective narrative that no signal
 * supports. This exists to be beaten, and to make the size of the improvement
 * measurable rather than asserted.
 */
export const digestV1 = defineTemplate({
  id: 'digest',
  version: 'v1',
  description: 'Baseline. Unstructured summary with no constraints.',
  inputSchema: DigestInputSchema,
  render(input) {
    return {
      system: 'You are a helpful assistant that summarises engineering work for business readers.',
      user: `Here is the engineering activity between ${input.periodStart} and ${input.periodEnd}:

${renderSignals(input.signals)}

Write a summary of the week for non-technical stakeholders. Use these sections: ${SECTIONS.join(', ')}.

Return JSON: an object with a "sections" array, each entry having "key", "heading", "body", and "signalIds".`,
    }
  },
})

/**
 * v2: structure and constraints.
 *
 * Adds fixed sections with definitions, an explicit reading level, a banned-term
 * list, and sentence-length guidance. Signals arrive as structured JSON with ids
 * rather than as prose.
 *
 * Hypothesis: structure fixes length and jargon, but fabrication persists,
 * because nothing here actually forces a claim to be grounded in a signal. If
 * faithfulness does not move between v1 and v2, that is the expected result and
 * not a failed experiment.
 */
export const digestV2 = defineTemplate({
  id: 'digest',
  version: 'v2',
  description: 'Adds fixed sections, a reading level, and a banned-term list.',
  inputSchema: DigestInputSchema,
  render(input) {
    return {
      system: `You write a weekly engineering digest for readers who cannot read code: founders, sales, customer success, and executives.

Write at a reading level of grade 9 or below. Prefer short sentences, mostly under 20 words. Use ordinary words.

Never use these words: leverage, utilise, robust, seamless, synergy, architecture, refactor, idempotent, latency, throughput, backpressure, orchestration, pipeline, endpoint, payload, schema, regression, deprecate.

When a technical thing must be named, say what it does rather than what it is called.`,
      user: `Engineering activity between ${input.periodStart} and ${input.periodEnd}, as JSON:

${renderSignals(input.signals)}

Write the digest with exactly these sections:
${SECTION_GUIDE}

Return JSON: an object with a "sections" array, each entry having "key", "heading", "body", and "signalIds".`,
    }
  },
})

/**
 * v3: grounding and audience.
 *
 * Every bullet must cite the signal ids that support it, there is a worked
 * contrast between a good and a bad bullet, and the model is explicitly told to
 * omit a section rather than pad it when the evidence is thin.
 *
 * Hypothesis: faithfulness rises sharply and readability improves modestly.
 *
 * The predicted risk is stated up front: forcing citations may make the tone
 * stilted, and the judge should catch that. If it does, the regression goes in
 * the CHANGELOG rather than being quietly dropped, because a revision that fixed
 * one thing and broke another is the more useful result to record.
 */
export const digestV3 = defineTemplate({
  id: 'digest',
  version: 'v3',
  description: 'Adds per-bullet grounding, a worked contrast, and permission to omit.',
  inputSchema: DigestInputSchema,
  render(input) {
    return {
      system: `You write a weekly engineering digest for readers who cannot read code: founders, sales, customer success, and executives.

Rules about the writing:
- Reading level grade 9 or below. Most sentences under 20 words.
- Never use these words: leverage, utilise, robust, seamless, synergy, architecture, refactor, idempotent, latency, throughput, backpressure, orchestration, pipeline, endpoint, payload, schema, regression, deprecate.
- Name what a thing does, not what engineers call it.

Rules about the facts, which matter more:
- Every sentence must be supported by one of the signals you are given.
- List the supporting signal ids for each section in "signalIds".
- Never state a number, a date, or a name that does not appear in the signals.
- Never explain why something happened unless a signal says why. "The checkout errors started after a deploy" is only allowed if a signal says so.
- If a section has no supporting signals, return it with an empty body. Do not pad it.

A good bullet: "Two billing customers stopped receiving invoice emails. The team has been working on it since Monday."
A bad bullet: "Billing reliability improved significantly this week thanks to the team's hard work." It names no signal, measures nothing, and could be written without reading the data at all.`,
      user: `Engineering activity between ${input.periodStart} and ${input.periodEnd}, as JSON:

${renderSignals(input.signals)}

Write the digest with exactly these sections:
${SECTION_GUIDE}

Return JSON: an object with a "sections" array, each entry having "key", "heading", "body", and "signalIds".`,
    }
  },
})

export const digestTemplates: Record<string, Template<DigestInput>> = {
  v1: digestV1,
  v2: digestV2,
  v3: digestV3,
}
