/**
 * Exports the subset of the contract that crosses the TypeScript/Python boundary
 * as JSON Schema, committed to `packages/shared/schema/`.
 *
 * The Python scoring service does not generate code from these. It asserts its own
 * pydantic models against them in a contract test, so a change on either side that
 * breaks the other fails CI rather than failing in production. That is cheaper than
 * a codegen step and it fails in a more useful place.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

import {
  FaithfulnessMetricSchema,
  JargonMetricSchema,
  JudgeScoreSchema,
  ReadabilityMetricSchema,
} from './evals.js'
import {
  ScoreBreakdownSchema,
  ScoreComponentsSchema,
  ScoreRequestSchema,
  ScoreResponseSchema,
} from './score.js'

const EXPORTS: Record<string, z.ZodType> = {
  'score-request': ScoreRequestSchema,
  'score-response': ScoreResponseSchema,
  'score-components': ScoreComponentsSchema,
  'score-breakdown': ScoreBreakdownSchema,
  'readability-metric': ReadabilityMetricSchema,
  'jargon-metric': JargonMetricSchema,
  'faithfulness-metric': FaithfulnessMetricSchema,
  'judge-score': JudgeScoreSchema,
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url))
  // dist/ at runtime, src/ under tsx. Either way the package root is one level up.
  const outDir = join(here, '..', 'schema')
  mkdirSync(outDir, { recursive: true })

  for (const [name, schema] of Object.entries(EXPORTS)) {
    const jsonSchema = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io: 'output',
    })
    const withMeta = {
      $id: `https://github.com/maisymylod/beacon/schema/${name}.json`,
      title: name,
      ...jsonSchema,
    }
    writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(withMeta, null, 2)}\n`, 'utf8')
    console.log(`wrote schema/${name}.json`)
  }
}

main()
