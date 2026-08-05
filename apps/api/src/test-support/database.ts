import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyPragmas, createDb, type Db } from '../db/client.js'

/**
 * Builds a real, migrated database for integration tests.
 *
 * The schema is applied by replaying the committed migration SQL rather than by
 * calling `prisma db push`. That means a test exercises the same DDL that ships,
 * so a migration that is valid in the schema but broken as SQL fails here rather
 * than on first deploy.
 *
 * Each database is a fresh file in a temp directory. SQLite cannot use WAL for an
 * in-memory database, and WAL is part of what is being tested, so a file it is.
 */

const MIGRATIONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'prisma',
  'migrations',
)

export type TestDb = {
  db: Db
  url: string
  cleanup: () => Promise<void>
}

function migrationStatements(): string[] {
  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  if (dirs.length === 0) {
    throw new Error(`No migrations found in ${MIGRATIONS_DIR}. Run "pnpm db:migrate" first.`)
  }

  return dirs.flatMap((dir) => {
    const sql = readFileSync(join(MIGRATIONS_DIR, dir, 'migration.sql'), 'utf8')
    return splitStatements(sql)
  })
}

/**
 * Splits a migration file into executable statements.
 *
 * Prisma's SQLite migrations are plain statements separated by semicolons with
 * `--` line comments, so a full SQL parser would be overkill. Comment lines are
 * dropped first because a trailing comment would otherwise become an empty
 * statement and error.
 */
function splitStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

export async function createTestDb(): Promise<TestDb> {
  const dir = mkdtempSync(join(tmpdir(), 'beacon-test-'))
  const file = join(dir, 'test.db')
  const url = `file:${file}`

  const db = createDb(url)
  await applyPragmas(db)

  for (const statement of migrationStatements()) {
    await db.$executeRawUnsafe(statement)
  }

  return {
    db,
    url,
    cleanup: async () => {
      await db.$disconnect()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
