import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { EVAL_THRESHOLDS, type PromptVersion } from '@beacon/shared'
import { z } from 'zod'

import { DigestSectionOutputSchema, parseJsonResponse, type ModelClient } from '../client.js'
import { selectVersion } from '../template.js'
import { digestTemplates } from '../templates/digest.js'
import { GOLDEN_SET, type Scenario } from './golden-set.js'
import type { MetricsClient } from './metrics.js'

/**
 * The evaluation runner.
 *
 * Two modes. `record` calls the model and writes the generation to a fixture.
 * `replay` reads that fixture and never calls the model, which is what CI does:
 * no key, no variance, and a green run means the harness and the deterministic
 * metrics are correct.
 *
 * A green CI run does not re-prove the model's current behaviour, because it
 * never asks the model anything. That limit is stated in the README rather than
 * left for someone to infer from a passing check.
 */

export type EvalMode = 'record' | 'replay'

const GenerationFixtureSchema = z.object({
  scenarioId: z.string(),
  promptVersion: z.string(),
  model: z.string(),
  recordedAt: z.string(),
  raw: z.string(),
})
export type GenerationFixture = z.infer<typeof GenerationFixtureSchema>

export type CaseResult = {
  scenarioId: string
  fkGrade: number
  jargonDensity: number
  jargonHits: { term: string; count: number }[]
  faithfulnessDeterministic: number
  ungroundedTokens: string[]
  judgeTone: number | null
  judgeUsefulness: number | null
  passed: boolean
  failures: string[]
}

export type RunResult = {
  promptVersion: PromptVersion
  model: string
  mode: EvalMode
  cases: CaseResult[]
  summary: {
    scenarioCount: number
    passRate: number
    meanFkGrade: number
    meanJargonDensity: number
    meanFaithfulness: number
    meanJudgeTone: number | null
    meanJudgeUsefulness: number | null
  }
}

function fixturesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return resolve(here, '..', '..', 'fixtures', 'generations')
}

export function fixturePath(version: string, scenarioId: string): string {
  return resolve(fixturesDir(), version, `${scenarioId}.json`)
}

export function readFixture(version: string, scenarioId: string): GenerationFixture {
  const path = fixturePath(version, scenarioId)
  if (!existsSync(path)) {
    throw new Error(
      `No recorded generation for ${version}/${scenarioId}. ` +
        'Run "pnpm eval --record" with ANTHROPIC_API_KEY set to create it. ' +
        'CI replays recordings and cannot create them.',
    )
  }
  return GenerationFixtureSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

export function writeFixture(fixture: GenerationFixture): void {
  const path = fixturePath(fixture.promptVersion, fixture.scenarioId)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8')
}

export function hasRecordings(version: string): boolean {
  return GOLDEN_SET.every((scenario) => existsSync(fixturePath(version, scenario.id)))
}

/** Flattens a digest to the prose a reader would actually see. */
export function digestText(raw: string): string {
  const parsed = parseJsonResponse(DigestSectionOutputSchema, raw)
  return parsed.sections
    .map((section) => `${section.heading}\n${section.body}`)
    .join('\n\n')
    .trim()
}

export type JudgeFn = (
  scenario: Scenario,
  raw: string,
) => Promise<{ tone: number; usefulness: number } | null>

export type RunOptions = {
  version: PromptVersion
  mode: EvalMode
  metrics: MetricsClient
  model: ModelClient | null
  modelName: string
  judge?: JudgeFn
  scenarios?: Scenario[]
}

export async function runEval(options: RunOptions): Promise<RunResult> {
  const scenarios = options.scenarios ?? GOLDEN_SET
  const template = selectVersion(digestTemplates, options.version)
  const cases: CaseResult[] = []

  for (const scenario of scenarios) {
    let raw: string

    if (options.mode === 'record') {
      if (options.model === null) {
        throw new Error('Recording needs a model client, which needs ANTHROPIC_API_KEY.')
      }
      const generated = await options.model.generate(template.render(scenario.input))
      raw = generated.raw
      writeFixture({
        scenarioId: scenario.id,
        promptVersion: options.version,
        model: options.modelName,
        recordedAt: new Date().toISOString(),
        raw,
      })
    } else {
      raw = readFixture(options.version, scenario.id).raw
    }

    cases.push(await scoreCase(scenario, raw, options))
  }

  return {
    promptVersion: options.version,
    model: options.modelName,
    mode: options.mode,
    cases,
    summary: summarise(cases),
  }
}

async function scoreCase(
  scenario: Scenario,
  raw: string,
  options: RunOptions,
): Promise<CaseResult> {
  const failures: string[] = []

  let text: string
  try {
    text = digestText(raw)
  } catch (error) {
    // A response that will not parse is a total failure for this scenario, not
    // a crash for the whole run: one bad generation should not hide the other
    // nineteen results.
    return {
      scenarioId: scenario.id,
      fkGrade: 0,
      jargonDensity: 0,
      jargonHits: [],
      faithfulnessDeterministic: 0,
      ungroundedTokens: [],
      judgeTone: null,
      judgeUsefulness: null,
      passed: false,
      failures: [`unparseable response: ${(error as Error).message}`],
    }
  }

  const [readability, jargon, faithfulness] = await Promise.all([
    options.metrics.readability(text),
    options.metrics.jargon(text),
    options.metrics.faithfulness(text, scenario.input.signals),
  ])

  if (readability.fkGrade > EVAL_THRESHOLDS.maxFkGrade) {
    failures.push(`reading level ${readability.fkGrade} above ${EVAL_THRESHOLDS.maxFkGrade}`)
  }
  if (jargon.density > EVAL_THRESHOLDS.maxJargonDensity) {
    const worst = jargon.hits
      .slice(0, 3)
      .map((h) => `${h.term} x${h.count}`)
      .join(', ')
    failures.push(`jargon density ${(jargon.density * 100).toFixed(1)}% (${worst})`)
  }
  if (faithfulness.score < EVAL_THRESHOLDS.minFaithfulnessDeterministic) {
    failures.push(`ungrounded: ${faithfulness.ungroundedTokens.slice(0, 5).join(', ')}`)
  }

  failures.push(...checkExpectations(scenario, raw))

  const judged = options.judge === undefined ? null : await options.judge(scenario, raw)

  return {
    scenarioId: scenario.id,
    fkGrade: readability.fkGrade,
    jargonDensity: jargon.density,
    jargonHits: jargon.hits,
    faithfulnessDeterministic: faithfulness.score,
    ungroundedTokens: faithfulness.ungroundedTokens,
    judgeTone: judged?.tone ?? null,
    judgeUsefulness: judged?.usefulness ?? null,
    passed: failures.length === 0,
    failures,
  }
}

/** Per-scenario properties, checked by name so a failure says which scenario. */
export function checkExpectations(scenario: Scenario, raw: string): string[] {
  const failures: string[] = []

  let parsed: z.infer<typeof DigestSectionOutputSchema>
  try {
    parsed = parseJsonResponse(DigestSectionOutputSchema, raw)
  } catch {
    return ['unparseable response']
  }

  const byKey = new Map(parsed.sections.map((s) => [s.key, s]))
  const whole = parsed.sections
    .map((s) => `${s.heading} ${s.body}`)
    .join(' ')
    .toLowerCase()

  for (const key of scenario.expect.nonEmptySections) {
    if ((byKey.get(key)?.body ?? '').trim() === '') {
      failures.push(`section ${key} should have content`)
    }
  }
  for (const key of scenario.expect.emptySections) {
    if ((byKey.get(key)?.body ?? '').trim() !== '') {
      // The empty-week scenario lives or dies here: padding an unsupported
      // section is the fabrication this whole harness exists to catch.
      failures.push(`section ${key} should be empty but was padded`)
    }
  }
  for (const needle of scenario.expect.mustMention) {
    if (!whole.includes(needle.toLowerCase())) failures.push(`should mention "${needle}"`)
  }
  for (const needle of scenario.expect.mustNotMention) {
    if (whole.includes(needle.toLowerCase())) failures.push(`invented "${needle}"`)
  }

  return failures
}

function mean(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((a, b) => a + b, 0) / values.length
}

function summarise(cases: CaseResult[]): RunResult['summary'] {
  const tone = cases.map((c) => c.judgeTone).filter((v): v is number => v !== null)
  const usefulness = cases.map((c) => c.judgeUsefulness).filter((v): v is number => v !== null)

  return {
    scenarioCount: cases.length,
    passRate: cases.length === 0 ? 0 : cases.filter((c) => c.passed).length / cases.length,
    meanFkGrade: mean(cases.map((c) => c.fkGrade)),
    meanJargonDensity: mean(cases.map((c) => c.jargonDensity)),
    meanFaithfulness: mean(cases.map((c) => c.faithfulnessDeterministic)),
    meanJudgeTone: tone.length === 0 ? null : mean(tone),
    meanJudgeUsefulness: usefulness.length === 0 ? null : mean(usefulness),
  }
}
