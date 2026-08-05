import { z } from 'zod'

/**
 * SQLite has no array or JSON column type, so list and object fields are stored as
 * TEXT. Every read goes through here.
 *
 * The point is to make the unsafe path unavailable. A bare `JSON.parse` returns
 * `any`, which defeats strict mode at exactly the boundary where the data is least
 * trustworthy, and then that `any` spreads silently through everything downstream.
 * Parsing through a schema means a corrupt or stale row fails at the read with a
 * message naming the column, instead of becoming an undefined property three layers
 * away.
 */

export class JsonColumnError extends Error {
  override readonly name = 'JsonColumnError'
  constructor(
    readonly column: string,
    message: string,
  ) {
    super(`${column}: ${message}`)
  }
}

export function parseJsonColumn<T extends z.ZodType>(
  column: string,
  schema: T,
  raw: string,
): z.infer<T> {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (cause) {
    throw new JsonColumnError(column, `is not valid JSON (${(cause as Error).message})`)
  }

  const result = schema.safeParse(decoded)
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '<root>'} ${i.message}`)
      .join('; ')
    throw new JsonColumnError(column, `failed validation (${issues})`)
  }
  return result.data
}

export function serializeJsonColumn(value: unknown): string {
  return JSON.stringify(value)
}

export const StringArray = z.array(z.string())

/** Labels, signal id lists, and eval failure lists are all plain string arrays. */
export function parseStringArrayColumn(column: string, raw: string): string[] {
  return parseJsonColumn(column, StringArray, raw)
}
