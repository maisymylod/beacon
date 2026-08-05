import { existsSync } from 'node:fs'
import { dirname, parse, resolve } from 'node:path'

/**
 * Loads .env using Node's built-in loader rather than a dependency.
 *
 * Node has shipped `process.loadEnvFile` since 20.12, and Beacon's engine floor is
 * already above that, so pulling in dotenv would buy nothing.
 *
 * Walks up from the starting directory to the filesystem root and loads the first
 * .env it finds. Callers run from several working directories (the repo root via
 * pnpm, apps/api via the Prisma CLI, a container workdir), and a fixed relative
 * path would silently miss the file in at least one of them. Silently missing it is
 * the bad case: the process would then fail on a blank DATABASE_URL and blame the
 * user for a file that exists.
 *
 * A missing .env is not an error. The stack is designed to run from .env.example
 * defaults, so it simply means every value comes from the real environment.
 *
 * @returns the path loaded, or null if no .env was found
 */
export function loadDotenv(startDir: string = process.cwd()): string | null {
  const root = parse(startDir).root
  let current = resolve(startDir)

  for (;;) {
    const candidate = resolve(current, '.env')
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate)
      return candidate
    }

    if (current === root) return null
    const parent = dirname(current)
    // Defensive: dirname of a root path returns itself, which would spin forever.
    if (parent === current) return null
    current = parent
  }
}
