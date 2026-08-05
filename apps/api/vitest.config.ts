import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: 'api',
    include: ['src/**/*.test.ts'],
    // Each integration test builds its own database, so there is no shared fixture
    // to serialize against.
    pool: 'threads',
  },
})
