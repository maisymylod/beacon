import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { EmptyState, ErrorState, Skeleton } from '../components/states.js'
import { api, type EvalRun } from '../lib/api.js'

/**
 * The eval dashboard.
 *
 * Deterministic and model-assisted metrics are visually separated rather than
 * sitting in one grid. Putting them side by side invites reading the judge score
 * as the same kind of number as the reading level, and it is not: one is
 * arithmetic, the other is an opinion with run-to-run variance. Only the first
 * group gates CI.
 */

const THRESHOLDS = { fkGrade: 9, jargon: 0.03, grounded: 1 }

export function EvalPage(): ReactNode {
  const runs = useQuery({ queryKey: ['evals'], queryFn: () => api.evals() })

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl">Evaluation</h1>
        <p className="text-ink-300 mt-1 max-w-2xl text-sm">
          How each prompt version scores across the golden set. Deterministic metrics gate the
          build. Judged metrics are measured and charted but gate nothing, because a score that
          varies between identical runs makes a build fail for no actionable reason.
        </p>
      </header>

      {runs.isPending ? <Skeleton rows={3} /> : null}
      {runs.isError ? <ErrorState error={runs.error} onRetry={() => void runs.refetch()} /> : null}

      {runs.isSuccess && runs.data.items.length === 0 ? (
        <EmptyState
          title="No evaluation runs recorded"
          description="The harness compares prompt versions across twenty fixture scenarios. It has not been run against this database yet."
          hint="pnpm eval --record"
        />
      ) : null}

      {runs.isSuccess && runs.data.items.length > 0 ? (
        <>
          <section>
            <h2 className="font-display text-ink-100 text-lg">
              Deterministic
              <span className="text-ink-500 ml-2 text-xs font-normal">these gate CI</span>
            </h2>
            <div className="panel mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-ink-500 border-ink-800 border-b text-left text-xs">
                    <th className="p-3 font-normal">Version</th>
                    <th className="p-3 font-normal">Scenarios</th>
                    <th className="p-3 font-normal">Passed</th>
                    <th className="p-3 font-normal">Reading level</th>
                    <th className="p-3 font-normal">Jargon</th>
                    <th className="p-3 font-normal">Grounded</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.data.items.map((run) => (
                    <DeterministicRow key={run.id} run={run} />
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-ink-500 mt-2 text-xs">
              Targets: reading level at or below {THRESHOLDS.fkGrade}, jargon at or below{' '}
              {(THRESHOLDS.jargon * 100).toFixed(0)}%, grounded at 100%.
            </p>
          </section>

          <section>
            <h2 className="font-display text-ink-100 text-lg">
              Model-assisted
              <span className="text-ink-500 ml-2 text-xs font-normal">reported, never gating</span>
            </h2>
            <div className="panel mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-ink-500 border-ink-800 border-b text-left text-xs">
                    <th className="p-3 font-normal">Version</th>
                    <th className="p-3 font-normal">Claim tracing</th>
                    <th className="p-3 font-normal">Tone</th>
                    <th className="p-3 font-normal">Usefulness</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.data.items.map((run) => (
                    <JudgedRow key={run.id} run={run} />
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </div>
  )
}

function mean(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null)
  if (present.length === 0) return null
  return present.reduce((a, b) => a + b, 0) / present.length
}

function DeterministicRow({ run }: { run: EvalRun }): ReactNode {
  const passed = run.cases.filter((c) => c.passed).length
  const fk = mean(run.cases.map((c) => c.fkGrade)) ?? 0
  const jargon = mean(run.cases.map((c) => c.jargonDensity)) ?? 0
  const grounded = mean(run.cases.map((c) => c.faithfulnessDeterministic)) ?? 0

  return (
    <tr className="border-ink-850 border-b last:border-0">
      <td className="p-3">{run.promptVersion}</td>
      <td className="text-ink-300 p-3">{run.cases.length}</td>
      <td className="p-3">
        {passed}/{run.cases.length}
      </td>
      <Cell value={fk.toFixed(1)} ok={fk <= THRESHOLDS.fkGrade} />
      <Cell value={`${(jargon * 100).toFixed(1)}%`} ok={jargon <= THRESHOLDS.jargon} />
      <Cell value={`${(grounded * 100).toFixed(0)}%`} ok={grounded >= THRESHOLDS.grounded} />
    </tr>
  )
}

function JudgedRow({ run }: { run: EvalRun }): ReactNode {
  const claim = mean(run.cases.map((c) => c.faithfulnessClaimLevel))
  const tone = mean(run.cases.map((c) => c.judgeTone))
  const useful = mean(run.cases.map((c) => c.judgeUsefulness))

  return (
    <tr className="border-ink-850 border-b last:border-0">
      <td className="p-3">{run.promptVersion}</td>
      <td className="text-ink-300 p-3">
        {claim === null ? <NotRun /> : `${(claim * 100).toFixed(0)}%`}
      </td>
      <td className="text-ink-300 p-3">{tone === null ? <NotRun /> : tone.toFixed(1)}</td>
      <td className="text-ink-300 p-3">{useful === null ? <NotRun /> : useful.toFixed(1)}</td>
    </tr>
  )
}

/* A missing judged score is "not measured", not zero. Rendering a dash rather
   than 0.0 keeps a skipped judge from looking like a failing one. */
function NotRun(): ReactNode {
  return (
    <span className="text-ink-700" title="Not measured in this run">
      —
    </span>
  )
}

function Cell({ value, ok }: { value: string; ok: boolean }): ReactNode {
  return (
    <td className={ok ? 'text-ink-100 p-3' : 'text-signal-400 p-3'}>
      {value}
      {ok ? null : <span className="ml-1 text-xs">over</span>}
    </td>
  )
}
