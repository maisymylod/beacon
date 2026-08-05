/**
 * An injectable clock.
 *
 * Two things in Beacon are time dependent and would otherwise be untestable:
 * deadline decay in scoring, and backoff between retries. Passing the clock in
 * means the retry tests assert real backoff arithmetic without ever sleeping, and
 * a suite that would take minutes of wall clock runs in milliseconds.
 */
export type Clock = {
  now(): Date
  sleep(ms: number): Promise<void>
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

export type FakeClock = Clock & {
  /** Every sleep this clock was asked to perform, in order, in milliseconds. */
  readonly sleeps: number[]
  advance(ms: number): void
}

/**
 * Records sleeps instead of performing them and advances only when told to.
 *
 * Tests can therefore assert the backoff schedule itself rather than the fact that
 * some waiting happened.
 */
export function createFakeClock(start: Date = new Date('2026-08-05T12:00:00.000Z')): FakeClock {
  let current = start.getTime()
  const sleeps: number[] = []

  return {
    sleeps,
    now: () => new Date(current),
    sleep: (ms) => {
      sleeps.push(ms)
      current += ms
      return Promise.resolve()
    },
    advance: (ms) => {
      current += ms
    },
  }
}
