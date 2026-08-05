/**
 * Beacon is SQLite only, and this is where that is enforced rather than merely
 * documented.
 *
 * There is deliberately no default connection string and no ambient fallback. If
 * DATABASE_URL is unset the process fails immediately with a message saying what to
 * do, instead of resolving against whatever database happens to be reachable from
 * the host. A local dev machine frequently has an unrelated database server
 * listening on a default port, and a tool that quietly finds it is a tool that can
 * quietly write to it.
 */

export class DatabaseUrlError extends Error {
  override readonly name = 'DatabaseUrlError'
}

const SQLITE_PREFIX = 'file:'

export function requireDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DATABASE_URL?.trim()

  if (!raw) {
    throw new DatabaseUrlError(
      'DATABASE_URL is not set. Beacon does not guess a default. ' +
        'Copy .env.example to .env, or export DATABASE_URL="file:./beacon.db".',
    )
  }

  if (!raw.startsWith(SQLITE_PREFIX)) {
    throw new DatabaseUrlError(
      `DATABASE_URL must be a local SQLite file URL beginning with "${SQLITE_PREFIX}", got "${redact(raw)}". ` +
        'Beacon runs on SQLite with no database server, so a host-and-port connection ' +
        'string is always a misconfiguration. See docs/adr/001-sqlite-over-a-database-server.md.',
    )
  }

  return raw
}

/** Never echo a full connection string back in an error: it may carry credentials. */
function redact(url: string): string {
  const scheme = url.split(':')[0] ?? 'unknown'
  return `${scheme}:...`
}
