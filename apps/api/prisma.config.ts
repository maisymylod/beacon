import { defineConfig } from 'prisma/config'

import { loadDotenv } from './src/config/dotenv.js'
import { requireDatabaseUrl } from './src/config/database-url.js'

// Prisma 7 does not load .env itself, and the CLI runs outside the app's own
// bootstrap, so the file is loaded explicitly here.
loadDotenv()

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx src/db/seed.ts',
  },
  datasource: {
    // Deliberately not `env('DATABASE_URL')` with a fallback. There is no default
    // connection string anywhere in this project: an unset or non-local value is a
    // hard failure, never something quietly resolved against whatever happens to be
    // running on the host.
    url: requireDatabaseUrl(),
  },
})
