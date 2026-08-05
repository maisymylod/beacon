import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    name: 'prompts',
    include: ['src/**/*.test.ts'],
  },
})
