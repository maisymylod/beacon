import { describe, expect, it } from 'vitest'

import { DatabaseUrlError, requireDatabaseUrl } from './database-url.js'

describe('requireDatabaseUrl', () => {
  it('accepts a local SQLite file URL', () => {
    expect(requireDatabaseUrl({ DATABASE_URL: 'file:./beacon.db' })).toBe('file:./beacon.db')
  })

  it('accepts an in-memory URL, which the tests rely on', () => {
    expect(requireDatabaseUrl({ DATABASE_URL: 'file::memory:' })).toBe('file::memory:')
  })

  it('throws when unset rather than falling back to a default', () => {
    expect(() => requireDatabaseUrl({})).toThrow(DatabaseUrlError)
  })

  it('treats whitespace as unset', () => {
    expect(() => requireDatabaseUrl({ DATABASE_URL: '   ' })).toThrow(DatabaseUrlError)
  })

  it('names the fix in the error, so the message is actionable', () => {
    expect(() => requireDatabaseUrl({})).toThrow(/\.env\.example/)
  })

  // The point of the guard: a developer machine often has an unrelated database
  // server on a default port, and a tool that quietly connects to one can quietly
  // write to it.
  it.each([
    ['postgresql://localhost:5432/other_app', 'postgres on the default port'],
    ['postgres://user:hunter2@127.0.0.1:5432/app', 'postgres with credentials'],
    ['mysql://localhost:3306/app', 'mysql'],
    ['http://localhost:8080', 'an http endpoint'],
  ])('rejects %s (%s)', (url) => {
    expect(() => requireDatabaseUrl({ DATABASE_URL: url })).toThrow(DatabaseUrlError)
  })

  it('never echoes credentials back in the error message', () => {
    const secret = 'hunter2'
    try {
      requireDatabaseUrl({ DATABASE_URL: `postgres://user:${secret}@127.0.0.1:5432/app` })
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(String(error)).not.toContain(secret)
      expect(String(error)).toContain('postgres:...')
    }
  })
})
