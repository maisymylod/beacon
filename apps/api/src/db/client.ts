import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'

import { PrismaClient } from '../generated/prisma/client.js'
import { requireDatabaseUrl } from '../config/database-url.js'

export type Db = PrismaClient

/**
 * Builds a client against an explicit SQLite URL.
 *
 * Prisma 7 requires a driver adapter rather than reading a URL from the schema,
 * which suits Beacon: the connection string is validated by `requireDatabaseUrl`
 * before it is ever handed to a driver, so there is exactly one place where the
 * "SQLite file, never a server" rule is enforced.
 */
export function createDb(url: string = requireDatabaseUrl()): Db {
  const adapter = new PrismaBetterSqlite3({ url })
  return new PrismaClient({ adapter })
}

/**
 * An isolated in-memory database. Each call is a fresh, empty instance, which is
 * what lets integration tests run in parallel without a shared file or a container.
 */
export function createInMemoryDb(): Db {
  const adapter = new PrismaBetterSqlite3({ url: ':memory:' })
  return new PrismaClient({ adapter })
}

/**
 * SQLite defaults to a rollback journal, where a reader and a writer block each
 * other. WAL lets reads proceed during a write, which matters because ingest runs
 * batched transactions while the API is serving the triage board.
 *
 * `busy_timeout` is the other half: without it a concurrent write fails instantly
 * with SQLITE_BUSY instead of waiting. This does not make SQLite multi-writer, it
 * just stops a brief overlap from surfacing as an error. Beacon still funnels all
 * writes through the API process, and that ceiling is documented in ADR-001 rather
 * than papered over.
 */
export async function applyPragmas(db: Db): Promise<void> {
  await db.$executeRawUnsafe('PRAGMA journal_mode = WAL')
  await db.$executeRawUnsafe('PRAGMA busy_timeout = 5000')
  await db.$executeRawUnsafe('PRAGMA foreign_keys = ON')
  // NORMAL is the standard pairing with WAL: durable across process crashes, and
  // only at risk from an OS-level crash, which is the right trade for this workload.
  await db.$executeRawUnsafe('PRAGMA synchronous = NORMAL')
}

export async function connect(url?: string): Promise<Db> {
  const db = url === undefined ? createDb() : createDb(url)
  await applyPragmas(db)
  return db
}
