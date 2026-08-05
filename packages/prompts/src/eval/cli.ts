import { PromptVersion } from '@beacon/shared'

import { createModelClient } from '../client.js'
import { createJudge } from './judge.js'
import { createMetricsClient } from './metrics.js'
import { formatComparison } from './report.js'
import { hasRecordings, runEval, type RunResult } from './runner.js'

/**
 * `pnpm eval` entry point.
 *
 *   pnpm eval               replay recordings, no key needed (what CI runs)
 *   pnpm eval --record      call the model and write fixtures (needs a key)
 *   pnpm eval --judge       also run the judge (needs a key, never gates)
 *   pnpm eval --version v3  restrict to one prompt version
 */

const VERSIONS = PromptVersion.options

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`)
}

function value(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

async function main(): Promise<void> {
  const record = flag('record')
  const wantJudge = flag('judge')
  const only = value('version')

  const versions = only === undefined ? VERSIONS : [PromptVersion.parse(only)]

  const apiKey = process.env.ANTHROPIC_API_KEY ?? ''
  const model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5'
  const judgeModel = process.env.ANTHROPIC_JUDGE_MODEL ?? 'claude-opus-5'
  const scoringUrl = process.env.SCORING_URL ?? 'http://127.0.0.1:8000'

  if ((record || wantJudge) && apiKey === '') {
    console.error(
      'ANTHROPIC_API_KEY is not set.\n' +
        '  --record and --judge call the model and need a key.\n' +
        '  Plain "pnpm eval" replays recorded generations and does not.',
    )
    process.exitCode = 1
    return
  }

  const metrics = createMetricsClient(scoringUrl)
  const modelClient = apiKey === '' ? null : createModelClient(apiKey, model)
  const judge = wantJudge && apiKey !== '' ? createJudge(apiKey, judgeModel) : undefined

  const runs: RunResult[] = []

  for (const version of versions) {
    if (!record && !hasRecordings(version)) {
      console.error(
        `No recorded generations for ${version}.\n` +
          '  Run "pnpm eval --record" with ANTHROPIC_API_KEY set to create them.\n' +
          '  Until then there is nothing to replay, and the numbers in\n' +
          '  packages/prompts/CHANGELOG.md are unfilled for the same reason.',
      )
      process.exitCode = 1
      return
    }

    console.log(`${record ? 'recording' : 'replaying'} ${version}...`)
    runs.push(
      await runEval({
        version,
        mode: record ? 'record' : 'replay',
        metrics,
        model: modelClient,
        modelName: model,
        ...(judge === undefined ? {} : { judge }),
      }),
    )
  }

  console.log(formatComparison(runs))

  // Only the deterministic thresholds decide the exit code. The judge is in the
  // report above and has no vote here, which is the whole of ADR-003 in one line.
  const failed = runs.some((run) => run.cases.some((c) => !c.passed))
  if (failed) {
    console.error('Evaluation failed: at least one scenario missed a deterministic threshold.')
    process.exitCode = 1
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
