import { describe, expect, it, vi } from 'vitest'

import { computeDelayMs, RetriesExhaustedError, withRetry } from './backoff.js'
import { createFakeClock } from './clock.js'

const options = { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 30_000 }

describe('computeDelayMs', () => {
  it('grows exponentially at the top of the jitter window', () => {
    const full = { ...options, random: () => 1 }
    expect(computeDelayMs(1, full)).toBe(500)
    expect(computeDelayMs(2, full)).toBe(1000)
    expect(computeDelayMs(3, full)).toBe(2000)
    expect(computeDelayMs(4, full)).toBe(4000)
  })

  it('caps at maxDelayMs rather than growing without bound', () => {
    const full = { ...options, random: () => 1 }
    expect(computeDelayMs(20, full)).toBe(30_000)
  })

  // Full jitter is the point: without it every caller that tripped the same limit
  // retries at the same instant and trips it again.
  it('spreads across the whole window, so it can return zero', () => {
    expect(computeDelayMs(3, { ...options, random: () => 0 })).toBe(0)
    expect(computeDelayMs(3, { ...options, random: () => 0.5 })).toBe(1000)
  })
})

describe('withRetry', () => {
  it('returns the first success without sleeping', async () => {
    const clock = createFakeClock()
    const result = await withRetry(() => Promise.resolve('ok'), { ...options, clock })

    expect(result).toBe('ok')
    expect(clock.sleeps).toEqual([])
  })

  it('does not retry an error the policy rejects', async () => {
    const clock = createFakeClock()
    const operation = vi.fn(() => Promise.reject(new Error('permanent')))

    await expect(withRetry(operation, { ...options, clock })).rejects.toThrow('permanent')
    expect(operation).toHaveBeenCalledTimes(1)
    expect(clock.sleeps).toEqual([])
  })

  it('retries a transient error and eventually succeeds', async () => {
    const clock = createFakeClock()
    let calls = 0

    const result = await withRetry(
      () => {
        calls += 1
        return calls < 3 ? Promise.reject(new Error('flaky')) : Promise.resolve('recovered')
      },
      { ...options, clock, random: () => 1, shouldRetry: () => ({ retry: true }) },
    )

    expect(result).toBe('recovered')
    expect(clock.sleeps).toEqual([500, 1000])
  })

  it('gives up after maxAttempts rather than retrying forever', async () => {
    const clock = createFakeClock()
    const operation = vi.fn(() => Promise.reject(new Error('always down')))

    await expect(
      withRetry(operation, {
        ...options,
        clock,
        random: () => 1,
        shouldRetry: () => ({ retry: true }),
      }),
    ).rejects.toBeInstanceOf(RetriesExhaustedError)

    expect(operation).toHaveBeenCalledTimes(5)
    expect(clock.sleeps).toEqual([500, 1000, 2000, 4000])
  })

  // The server knows when it will accept traffic again. Guessing shorter is just a
  // way of being rejected twice.
  it('honours a Retry-After longer than the computed delay', async () => {
    const clock = createFakeClock()
    let calls = 0

    await withRetry(
      () => {
        calls += 1
        return calls < 2 ? Promise.reject(new Error('rate limited')) : Promise.resolve('ok')
      },
      {
        ...options,
        clock,
        random: () => 1,
        shouldRetry: () => ({ retry: true, retryAfterMs: 12_000 }),
      },
    )

    expect(clock.sleeps).toEqual([12_000])
  })

  it('ignores a Retry-After shorter than the computed backoff', async () => {
    const clock = createFakeClock()
    let calls = 0

    await withRetry(
      () => {
        calls += 1
        return calls < 3 ? Promise.reject(new Error('rate limited')) : Promise.resolve('ok')
      },
      {
        ...options,
        clock,
        random: () => 1,
        shouldRetry: () => ({ retry: true, retryAfterMs: 10 }),
      },
    )

    expect(clock.sleeps).toEqual([500, 1000])
  })

  // The whole reason the clock is injected: a real implementation would make this
  // suite take seven and a half seconds of wall clock.
  it('asserts the schedule without any real waiting', async () => {
    const clock = createFakeClock()
    const started = Date.now()

    await expect(
      withRetry(() => Promise.reject(new Error('down')), {
        ...options,
        clock,
        random: () => 1,
        shouldRetry: () => ({ retry: true }),
      }),
    ).rejects.toBeInstanceOf(RetriesExhaustedError)

    expect(clock.sleeps.reduce((a, b) => a + b, 0)).toBe(7500)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
