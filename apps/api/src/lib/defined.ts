/**
 * Drops keys whose value is `undefined`.
 *
 * `exactOptionalPropertyTypes` distinguishes "absent" from "present and undefined",
 * and Prisma's generated input types accept the former but not the latter. A zod
 * `.partial()` result omits absent keys at runtime but is typed as optional-and-
 * possibly-undefined, so spreading one into a Prisma call is a type error even
 * though the value is correct.
 *
 * Narrowing the type here is better than casting at each call site, because a cast
 * would also silence a genuinely wrong shape.
 */
export function definedOnly<T extends Record<string, unknown>>(
  input: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const output: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value
  }

  return output as { [K in keyof T]?: Exclude<T[K], undefined> }
}
