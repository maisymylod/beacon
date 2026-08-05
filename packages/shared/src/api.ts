import { z } from 'zod'

/** Cursor pagination throughout. Offsets skip or repeat rows when data shifts mid-scroll. */
export const PaginationInputSchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})
export type PaginationInput = z.infer<typeof PaginationInputSchema>

export function paginated<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  })
}

export type Page<T> = {
  items: T[]
  nextCursor: string | null
}

/**
 * RFC 7807 problem details. One error shape across the whole API so the frontend
 * has exactly one thing to render, and `retryable` so it knows whether offering a
 * retry button is honest.
 */
export const ProblemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  retryable: z.boolean(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
})
export type Problem = z.infer<typeof ProblemSchema>

export const HealthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  checks: z.object({
    database: z.enum(['ok', 'failed']),
    scoring: z.enum(['ok', 'failed', 'skipped']),
  }),
})
export type Health = z.infer<typeof HealthSchema>
