import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'

import type { Scenario } from './golden-set.js'
import { digestText } from './runner.js'

/**
 * LLM-as-judge for tone and usefulness.
 *
 * The rubric is a checked-in file rather than an inline string, so the criteria
 * can be reviewed and argued with in a pull request like any other artifact.
 *
 * These scores are reported and charted. They never gate CI: see ADR-003.
 */

export const JudgeVerdictSchema = z.object({
  rationale: z.string(),
  tone: z.number().min(1).max(5),
  usefulness: z.number().min(1).max(5),
})
export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>

export function loadRubric(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return readFileSync(resolve(here, '..', '..', 'rubric', 'judge.md'), 'utf8')
}

export function createJudge(apiKey: string, model: string) {
  const client = new Anthropic({ apiKey })
  const rubric = loadRubric()

  return async function judge(scenario: Scenario, raw: string): Promise<JudgeVerdict | null> {
    let text: string
    try {
      text = digestText(raw)
    } catch {
      return null
    }

    // Structured output rather than an assistant prefill: prefills return a 400
    // on the current models, and a schema removes the parsing guesswork anyway.
    const response = await client.messages.create({
      model,
      max_tokens: 2048,
      system: `You are judging a weekly engineering digest against a rubric.\n\n${rubric}`,
      messages: [
        {
          role: 'user',
          content: `The digest was generated from these signals:

${JSON.stringify(scenario.input.signals, null, 2)}

The digest:

${text}

Give your rationale first, then the two scores.`,
        },
      ],
      output_config: {
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: {
              rationale: { type: 'string' },
              tone: { type: 'integer', enum: [1, 2, 3, 4, 5] },
              usefulness: { type: 'integer', enum: [1, 2, 3, 4, 5] },
            },
            required: ['rationale', 'tone', 'usefulness'],
            additionalProperties: false,
          },
        },
      },
    })

    const body = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('')

    const parsed = JudgeVerdictSchema.safeParse(JSON.parse(body))
    // A judge that returns something unexpected loses its vote for this
    // scenario rather than failing the run. It gates nothing, so a missing
    // score is a gap in a report, not a broken build.
    return parsed.success ? parsed.data : null
  }
}
