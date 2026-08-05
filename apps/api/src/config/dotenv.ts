import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Loads .env using Node's built-in loader rather than a dependency. Node has
 * shipped `process.loadEnvFile` since 20.12 and Beacon's engine floor is above
 * that, so dotenv would buy nothing.
 *
 * The search walks up from the starting directory, because callers run from
 * several working directories: the repo root under pnpm, apps/api under the Prisma
 * CLI, and a workdir inside a container. A fixed relative path would silently miss
 * the file in at least one of them, and the process would then fail on a blank
 * DATABASE_URL while blaming the user for a file that exists.
 *
 * The walk stops at the repository root, and that bound is the important part. An
 * unbounded walk would keep climbing into the user's home directory and beyond, so
 * an unrelated .env sitting anywhere above the checkout would be loaded into this
 * process. That is how a project quietly inherits credentials belonging to
 * something else entirely. Outside a repository the function loads nothing at all
 * rather than guessing.
 */

const ROOT_MARKERS = ['pnpm-workspace.yaml', '.git'] as const

/** The nearest ancestor that looks like the repository root, or null if there is none. */
export function findRepoRoot(startDir: string): string | null {
  let current = resolve(startDir)

  for (;;) {
    if (ROOT_MARKERS.some((marker) => existsSync(resolve(current, marker)))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Resolves which .env would be loaded, without loading it.
 *
 * Separate from `loadDotenv` so the search can be tested directly. Testing the
 * loader itself would mean mutating the real process environment.
 */
export function resolveDotenvPath(startDir: string = process.cwd()): string | null {
  const root = findRepoRoot(startDir)
  if (root === null) return null

  let current = resolve(startDir)

  for (;;) {
    const candidate = resolve(current, '.env')
    if (existsSync(candidate)) return candidate

    if (current === root) return null
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * A missing .env is not an error. The stack is designed to run from .env.example
 * defaults, so it simply means every value comes from the real environment.
 *
 * @returns the path loaded, or null if no .env was found within the repository
 */
export function loadDotenv(startDir: string = process.cwd()): string | null {
  const path = resolveDotenvPath(startDir)
  if (path === null) return null

  process.loadEnvFile(path)
  return path
}
