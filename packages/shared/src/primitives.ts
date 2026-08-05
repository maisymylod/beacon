import { z } from 'zod'

/** All timestamps cross the wire as ISO 8601 strings in UTC. */
export const IsoDateTime = z.iso.datetime()
export type IsoDateTime = z.infer<typeof IsoDateTime>

export const Cuid = z.string().min(1)
export type Cuid = z.infer<typeof Cuid>

/**
 * Every WSJF input is bounded to 0..10. Bounding at the schema rather than in the
 * scoring service means an out-of-range override is rejected at the API edge, so
 * the engine never has to defend against inputs it was not designed for.
 */
export const ComponentScore = z.number().min(0).max(10)
export type ComponentScore = z.infer<typeof ComponentScore>

/**
 * Documented ceiling of the scoring formula: max cost of delay (30) divided by the
 * zero-effort floor (0.5), times the maximum overdue multiplier (4.0).
 */
export const MAX_TOTAL_SCORE = 240
export const MIN_EFFORT = 0.5
export const DEADLINE_TAU_DAYS = 5
export const DEADLINE_PEAK_MULTIPLIER = 3
export const OVERDUE_SATURATION_DAYS = 7
