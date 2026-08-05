import { EVAL_THRESHOLDS } from '@beacon/shared'

import type { RunResult } from './runner.js'

/**
 * The comparison table.
 *
 * Deterministic and model-assisted metrics are printed in separate blocks. A
 * single grid would invite reading the judge score as though it were the same
 * kind of number as the reading level, and it is not: one is arithmetic, the
 * other is an opinion with run-to-run variance.
 */

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function pad(text: string, width: number): string {
  return text.padEnd(width)
}

export function formatComparison(runs: RunResult[]): string {
  if (runs.length === 0) return 'No runs to compare.'

  const lines: string[] = []
  const w = 10

  lines.push('')
  lines.push('Deterministic metrics (these gate CI)')
  lines.push('─'.repeat(72))
  lines.push(
    `${pad('version', 10)}${pad('pass', w)}${pad('FK grade', w)}${pad('jargon', w)}${pad('grounded', w)}`,
  )

  for (const run of runs) {
    const s = run.summary
    lines.push(
      pad(run.promptVersion, 10) +
        pad(pct(s.passRate), w) +
        pad(s.meanFkGrade.toFixed(2), w) +
        pad(pct(s.meanJargonDensity), w) +
        pad(pct(s.meanFaithfulness), w),
    )
  }

  lines.push('')
  lines.push(
    `thresholds: FK grade <= ${EVAL_THRESHOLDS.maxFkGrade}, ` +
      `jargon <= ${pct(EVAL_THRESHOLDS.maxJargonDensity)}, ` +
      `grounded = ${pct(EVAL_THRESHOLDS.minFaithfulnessDeterministic)}`,
  )

  const judged = runs.filter((r) => r.summary.meanJudgeTone !== null)
  lines.push('')
  lines.push('Model-assisted metrics (reported, never gating)')
  lines.push('─'.repeat(72))

  if (judged.length === 0) {
    lines.push('no judge scores in this run')
  } else {
    lines.push(`${pad('version', 10)}${pad('tone', w)}${pad('usefulness', 12)}`)
    for (const run of judged) {
      lines.push(
        pad(run.promptVersion, 10) +
          pad((run.summary.meanJudgeTone ?? 0).toFixed(2), w) +
          pad((run.summary.meanJudgeUsefulness ?? 0).toFixed(2), 12),
      )
    }
  }

  // Deltas make a regression impossible to miss. Reporting only the winning
  // direction is how a prompt "improvement" that broke something gets shipped.
  if (runs.length > 1) {
    const first = runs[0]!
    const last = runs.at(-1)!
    lines.push('')
    lines.push(`Change from ${first.promptVersion} to ${last.promptVersion}`)
    lines.push('─'.repeat(72))
    lines.push(delta('pass rate', first.summary.passRate, last.summary.passRate, true, pct))
    lines.push(
      delta('FK grade', first.summary.meanFkGrade, last.summary.meanFkGrade, false, (v) =>
        v.toFixed(2),
      ),
    )
    lines.push(
      delta('jargon', first.summary.meanJargonDensity, last.summary.meanJargonDensity, false, pct),
    )
    lines.push(
      delta('grounded', first.summary.meanFaithfulness, last.summary.meanFaithfulness, true, pct),
    )
    if (first.summary.meanJudgeTone !== null && last.summary.meanJudgeTone !== null) {
      lines.push(
        delta('tone', first.summary.meanJudgeTone, last.summary.meanJudgeTone, true, (v) =>
          v.toFixed(2),
        ),
      )
    }
  }

  const failing = runs.flatMap((run) =>
    run.cases
      .filter((c) => !c.passed)
      .map((c) => `  ${run.promptVersion}/${c.scenarioId}: ${c.failures.join('; ')}`),
  )

  if (failing.length > 0) {
    lines.push('')
    lines.push('Failing scenarios')
    lines.push('─'.repeat(72))
    lines.push(...failing)
  }

  lines.push('')
  return lines.join('\n')
}

function delta(
  label: string,
  before: number,
  after: number,
  higherIsBetter: boolean,
  format: (v: number) => string,
): string {
  const change = after - before
  const improved = higherIsBetter ? change > 0 : change < 0
  const marker = Math.abs(change) < 1e-9 ? '  ' : improved ? '↑ ' : '↓ '
  const direction = Math.abs(change) < 1e-9 ? 'unchanged' : improved ? 'better' : 'WORSE'

  return `${marker}${pad(label, 12)}${pad(format(before), 10)}→ ${pad(format(after), 10)}${direction}`
}
