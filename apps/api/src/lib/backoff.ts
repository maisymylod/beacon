import type { Clock } from './clock.js'

/**
 * Exponential backoff with full jitter, and a hard attempt ceiling.
 *
 * Full jitter rather than a fixed doubling: when a rate limit trips, every in
 * flight request tends to fail at once, and a deterministic schedule makes them all
 * retry at the same instant and trip it again. Randomising across the whole window
 * spreads the retries out.
 *
 * `Retry-After` from the server always wins over the computed delay. The server
 * knows when it will accept traffic again and guessing shorter is just a way of
 * being rejected twice.
 *
 * The attempt ceiling matters as much as the delays. Retrying forever turns a
 * permanent failure into an invisible one, so the caller is expected to dead-letter
 * whatever exhausts its attempts.
 */

export type BackoffOptions = {
  maxAttempts: number
  baseDelayMs: number
  maxDelayMs: number
  /** Injectable for tests. Defaults to Math.random. */
  random?: () => number
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
}

export function computeDelayMs(attempt: number, options: BackoffOptions): number {
  const random = options.random ?? Math.random
  const exponential = Math.min(options.baseDelayMs * 2 ** (attempt - 1), options.maxDelayMs)
  return Math.floor(random() * exponential)
}

export class RetriesExhaustedError extends Error {
  override readonly name = 'RetriesExhaustedError'
  constructor(
    readonly attempts: number,
    override readonly cause: unknown,
  ) {
    super(`Gave up after ${attempts} attempts: ${describe(cause)}`)
  }
}

export type RetryDecision = { retry: false } | { retry: true; retryAfterMs?: number | undefined }

export type RetryOptions = BackoffOptions & {
  clock: Clock
  /**
   * Decides whether an error is worth retrying. Defaults to retrying nothing,
   * because silently retrying a permanent error is worse than failing fast.
   */
  shouldRetry?: (error: unknown, attempt: number) => RetryDecision
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const shouldRetry = options.shouldRetry ?? (() => ({ retry: false }))

  let lastError: unknown

  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    try {
      return await operation(attempt)
    } catch (error) {
      lastError = error

      if (attempt === options.maxAttempts) break

      const decision = shouldRetry(error, attempt)
      if (!decision.retry) throw error

      const computed = computeDelayMs(attempt, options)
      // A server-supplied Retry-After is authoritative, never negotiated down.
      const delayMs =
        decision.retryAfterMs === undefined ? computed : Math.max(decision.retryAfterMs, computed)

      options.onRetry?.({ attempt, delayMs, error })
      await options.clock.sleep(delayMs)
    }
  }

  throw new RetriesExhaustedError(options.maxAttempts, lastError)
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}
