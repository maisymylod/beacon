import type { ReactNode } from 'react'

import { ApiProblem } from '../lib/api.js'

/**
 * The three async states, as components rather than as inline ternaries.
 *
 * The distinction that matters most here is between "there is no data" and
 * "there is data but none of it matches your filters". They look identical to a
 * naive `items.length === 0` check and they need completely different copy: one
 * tells you how to get started, the other tells you to clear a filter. Getting
 * that wrong is how a user concludes the product is broken.
 */

export function Skeleton({ rows = 4 }: { rows?: number }): ReactNode {
  return (
    <div className="space-y-3" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="panel h-16 animate-pulse"
          // Staggered so it reads as content arriving rather than one block
          // pulsing, which is easier to mistake for a frozen page.
          style={{ animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  )
}

export function ErrorState({
  error,
  onRetry,
}: {
  error: unknown
  onRetry?: () => void
}): ReactNode {
  const problem = error instanceof ApiProblem ? error.problem : null
  const message =
    problem?.detail ??
    problem?.title ??
    (error instanceof Error ? error.message : 'Something went wrong.')

  // Only offer a retry when the server said one might work. A retry button on a
  // 422 is a lie that costs the user three clicks to discover.
  const retryable = error instanceof ApiProblem ? error.retryable : true

  return (
    <div className="panel border-danger-500/40 p-6" role="alert">
      <h3 className="text-danger-500 font-display text-lg">
        {problem?.title ?? 'Something went wrong'}
      </h3>
      <p className="text-ink-300 mt-2 text-sm">{message}</p>

      {retryable && onRetry !== undefined ? (
        <button
          type="button"
          onClick={onRetry}
          className="bg-ink-800 hover:bg-ink-700 text-ink-100 mt-4 rounded-md px-3 py-1.5 text-sm"
        >
          Try again
        </button>
      ) : null}

      {!retryable ? (
        <p className="text-ink-500 mt-3 text-xs">
          Retrying will not help with this one. The request itself needs to change.
        </p>
      ) : null}
    </div>
  )
}

export function EmptyState({
  title,
  description,
  action,
  hint,
}: {
  title: string
  description: string
  action?: ReactNode
  hint?: string
}): ReactNode {
  return (
    <div className="panel border-dashed p-8 text-center">
      <h3 className="font-display text-ink-100 text-lg">{title}</h3>
      <p className="text-ink-300 mx-auto mt-2 max-w-md text-sm leading-relaxed">{description}</p>
      {action !== undefined ? <div className="mt-5">{action}</div> : null}
      {hint !== undefined ? <p className="text-ink-500 mt-4 font-mono text-xs">{hint}</p> : null}
    </div>
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled = false,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'quiet'
  disabled?: boolean
}): ReactNode {
  const styles = {
    default: 'bg-ink-800 hover:bg-ink-700 text-ink-100',
    primary: 'bg-signal-600 hover:bg-signal-500 text-ink-950 font-medium',
    quiet: 'text-ink-300 hover:text-ink-100 hover:bg-ink-850',
  }[variant]

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  )
}
