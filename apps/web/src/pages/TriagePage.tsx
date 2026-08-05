import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'

import { Button, EmptyState, ErrorState, Skeleton } from '../components/states.js'
import { TranslateDrawer } from '../components/TranslateDrawer.js'
import { api, type ScoredSignal } from '../lib/api.js'

/**
 * The triage board.
 *
 * Expanding a row shows the derivation, not just a bigger number. The point of
 * the whole scoring engine is that someone who disagrees with the ordering can
 * see which term to argue with, and that only works if the breakdown is one
 * click away rather than buried in an API response.
 */

export function TriagePage(): ReactNode {
  const queryClient = useQueryClient()
  const [kind, setKind] = useState<string>('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [comparing, setComparing] = useState<[string, string] | null>(null)
  const [translating, setTranslating] = useState<ScoredSignal | null>(null)

  const params = kind === '' ? '?limit=50' : `?limit=50&kind=${kind}`
  const queue = useQuery({
    queryKey: ['queue', kind],
    queryFn: () => api.queue(params),
  })

  const comparison = useQuery({
    queryKey: ['compare', comparing],
    queryFn: () => api.compare(comparing![0], comparing![1]),
    enabled: comparing !== null,
  })

  const filtered = kind !== ''

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl">Triage</h1>
          <p className="text-ink-300 mt-1 text-sm">
            Ranked by cost of delay divided by effort, escalated as a deadline approaches.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value)
              setExpanded(null)
            }}
            className="bg-ink-900 border-ink-800 text-ink-100 rounded-md border px-3 py-1.5 text-sm"
            aria-label="Filter by kind"
          >
            <option value="">All kinds</option>
            <option value="error_event">Error events</option>
            <option value="issue">Issues</option>
            <option value="pull_request">Pull requests</option>
            <option value="review_request">Review requests</option>
            <option value="support_ticket">Support tickets</option>
          </select>
          <Button onClick={() => void queue.refetch()}>Refresh</Button>
        </div>
      </header>

      {queue.isPending ? <Skeleton rows={6} /> : null}

      {queue.isError ? (
        <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
      ) : null}

      {/* Two genuinely different empty states. "Nothing here yet" tells you how
          to get started; "nothing matches" tells you to clear a filter. Merging
          them would send a filtering user off to run a seed command. */}
      {queue.isSuccess && queue.data.items.length === 0 && !filtered ? (
        <EmptyState
          title="No signals yet"
          description="Nothing has been ingested. Pull in the sample data to see the board with a realistic week on it, or connect a source."
          action={
            <Button
              variant="primary"
              onClick={() => {
                void (async () => {
                  await api.sync('mock')
                  await queryClient.invalidateQueries({ queryKey: ['queue'] })
                })()
              }}
            >
              Load sample data
            </Button>
          }
          hint="pnpm seed"
        />
      ) : null}

      {queue.isSuccess && queue.data.items.length === 0 && filtered ? (
        <EmptyState
          title="No signals match this filter"
          description="There is data on the board, but none of it is of this kind. Clear the filter to see everything."
          action={<Button onClick={() => setKind('')}>Clear filter</Button>}
        />
      ) : null}

      {comparing !== null ? (
        <div className="panel border-signal-600/40 p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-signal-400 text-base">Why this ordering</h2>
              {comparison.isPending ? (
                <p className="text-ink-300 mt-2 text-sm">Working it out...</p>
              ) : comparison.isError ? (
                <p className="text-danger-500 mt-2 text-sm">Could not compare these two.</p>
              ) : (
                <p className="text-ink-100 mt-2 text-sm">
                  {(comparison.data as { summary: string }).summary}
                </p>
              )}
            </div>
            <Button variant="quiet" onClick={() => setComparing(null)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}

      {queue.isSuccess && queue.data.items.length > 0 ? (
        <ol className="space-y-2">
          {queue.data.items.map((item, index) => (
            <QueueRow
              key={item.signal.id}
              item={item}
              expanded={expanded === item.signal.id}
              onToggle={() => setExpanded(expanded === item.signal.id ? null : item.signal.id)}
              onCompare={
                index === 0
                  ? undefined
                  : () => setComparing([queue.data.items[0]!.signal.id, item.signal.id])
              }
              onTranslate={() => setTranslating(item)}
            />
          ))}
        </ol>
      ) : null}

      {translating !== null ? (
        <TranslateDrawer signal={translating.signal} onClose={() => setTranslating(null)} />
      ) : null}
    </div>
  )
}

function QueueRow({
  item,
  expanded,
  onToggle,
  onCompare,
  onTranslate,
}: {
  item: ScoredSignal
  expanded: boolean
  onToggle: () => void
  onCompare?: (() => void) | undefined
  onTranslate: () => void
}): ReactNode {
  const { signal, score, rank } = item
  const days = score.derived.daysUntilDue
  const overdue = days !== null && days < 0

  return (
    <li className="panel overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="hover:bg-ink-850 flex w-full items-center gap-4 px-4 py-3 text-left transition-colors"
      >
        <span className="text-ink-500 w-8 shrink-0 text-sm">#{rank}</span>

        <span
          className={clsx(
            'w-16 shrink-0 text-right text-lg',
            overdue ? 'text-signal-400' : 'text-ink-100',
          )}
        >
          {score.total.toFixed(1)}
        </span>

        <span className="min-w-0 flex-1">
          <span className="text-ink-100 block truncate text-sm">{signal.title}</span>
          <span className="text-ink-500 mt-0.5 block text-xs">
            {signal.project ?? 'no project'} · {signal.kind.replace('_', ' ')}
            {signal.severity !== null ? ` · ${signal.severity}` : ''}
            {score.inputSource !== 'derived' ? ' · adjusted by a person' : ''}
          </span>
        </span>

        {days !== null ? (
          <span
            className={clsx(
              'shrink-0 rounded-full px-2 py-0.5 text-xs',
              overdue ? 'bg-signal-600/20 text-signal-400' : 'bg-ink-800 text-ink-300',
            )}
          >
            {overdue ? `${Math.abs(Math.round(days))}d overdue` : `${Math.round(days)}d left`}
          </span>
        ) : null}
      </button>

      {expanded ? (
        <div className="border-ink-800 space-y-4 border-t px-4 py-4">
          <div className="space-y-2">
            {score.contributions.map((c) => (
              <div key={c.label} className="flex items-center gap-3">
                <span className="text-ink-300 w-32 shrink-0 text-xs">{c.label}</span>
                <div className="metric-bar flex-1">
                  <div
                    className="bg-ink-500 h-full rounded-full"
                    style={{ width: `${Math.max(c.sharePct, 1)}%` }}
                  />
                </div>
                <span className="text-ink-300 w-20 shrink-0 text-right text-xs">
                  {c.value.toFixed(1)} · {c.sharePct.toFixed(0)}%
                </span>
              </div>
            ))}
          </div>

          <dl className="text-ink-300 grid grid-cols-2 gap-x-6 gap-y-1 text-xs sm:grid-cols-4">
            <Stat label="Cost of delay" value={score.derived.costOfDelay.toFixed(1)} />
            <Stat label="Effort" value={score.components.effort.toFixed(1)} />
            <Stat label="Base" value={score.derived.wsjfBase.toFixed(2)} />
            <Stat
              label="Deadline"
              value={`${score.derived.deadlineMultiplier.toFixed(2)}x`}
              highlight={score.derived.deadlineMultiplier > 1.01}
            />
          </dl>

          <ul className="space-y-1">
            {score.reasons.map((reason) => (
              <li key={reason} className="text-ink-300 flex gap-2 text-sm">
                <span className="text-ink-700" aria-hidden>
                  ·
                </span>
                {reason}
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap gap-2">
            <Button variant="quiet" onClick={onTranslate}>
              Translate this for me
            </Button>
            {onCompare !== undefined ? (
              <Button variant="quiet" onClick={onCompare}>
                Why is this below #1?
              </Button>
            ) : null}
            {signal.url !== null ? (
              <a
                href={signal.url}
                target="_blank"
                rel="noreferrer"
                className="text-ink-300 hover:text-ink-100 hover:bg-ink-850 rounded-md px-3 py-1.5 text-sm"
              >
                Open source
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  )
}

function Stat({
  label,
  value,
  highlight = false,
}: {
  label: string
  value: string
  highlight?: boolean
}): ReactNode {
  return (
    <div>
      <dt className="text-ink-500">{label}</dt>
      <dd className={clsx('mt-0.5', highlight ? 'text-signal-400' : 'text-ink-100')}>{value}</dd>
    </div>
  )
}
