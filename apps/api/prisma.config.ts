import { defineConfig } from 'prisma/config'

import { requireDatabaseUrl } from './src/config/database-url.js'
import { loadDotenv } from './src/config/dotenv.js'

// Prisma 7 does not load .env itself, and the CLI runs outside the app's own
// bootstrap, so the file is loaded explicitly here.
loadDotenv()

/**
 * The connection is supplied only when DATABASE_URL is actually set.
 *
 * Prisma needs a datasource for migrate and introspect, but not for `generate`.
 * Omitting it when unset means a fresh clone can install and generate a client
 * before anyone has written a .env, while `prisma migrate` still fails with
 * Prisma's own clear message about a missing connection.
 *
 * What it deliberately does not do is invent a default. If DATABASE_URL is set at
 * all it goes through `requireDatabaseUrl`, so a value pointing at a database
 * server is rejected here exactly as it is at runtime.
 */
function cliDatasource(): { datasource: { url: string } } | Record<string, never> {
  if (!process.env.DATABASE_URL?.trim()) return {}
  return { datasource: { url: requireDatabaseUrl() } }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx src/db/seed.ts',
  },
  ...cliDatasource(),
})
