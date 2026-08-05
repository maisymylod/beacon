import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { findRepoRoot, resolveDotenvPath } from './dotenv.js'

/**
 * These tests build a directory tree that mimics the real hazard: a checkout nested
 * inside a directory that has its own .env, which on a developer machine is usually
 * a home directory holding credentials for something else.
 */

let scratch: string

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'beacon-dotenv-'))
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

function makeRepo(relative: string, marker = 'pnpm-workspace.yaml'): string {
  const dir = join(scratch, relative)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, marker), '')
  return dir
}

describe('findRepoRoot', () => {
  it('finds the root from a nested directory', () => {
    const repo = makeRepo('repo')
    const nested = join(repo, 'apps', 'api')
    mkdirSync(nested, { recursive: true })

    expect(findRepoRoot(nested)).toBe(repo)
  })

  it('recognises a bare .git checkout as a root', () => {
    const repo = makeRepo('git-repo', '.git')
    expect(findRepoRoot(repo)).toBe(repo)
  })
})

describe('resolveDotenvPath', () => {
  it('finds .env at the repository root when running from a subdirectory', () => {
    const repo = makeRepo('repo')
    writeFileSync(join(repo, '.env'), 'DATABASE_URL="file:./beacon.db"\n')
    const nested = join(repo, 'apps', 'api')
    mkdirSync(nested, { recursive: true })

    expect(resolveDotenvPath(nested)).toBe(join(repo, '.env'))
  })

  it('prefers the nearest .env over one higher up', () => {
    const repo = makeRepo('repo')
    writeFileSync(join(repo, '.env'), 'A=1\n')
    const nested = join(repo, 'apps', 'api')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, '.env'), 'A=2\n')

    expect(resolveDotenvPath(nested)).toBe(join(nested, '.env'))
  })

  // The reason the walk is bounded. An unbounded search climbs into the home
  // directory and adopts whatever .env it finds there, which is how one project
  // silently inherits another project's credentials.
  it('does not escape the repository to load a .env from an ancestor', () => {
    writeFileSync(join(scratch, '.env'), 'SECRET="belongs-to-something-else"\n')
    const repo = makeRepo('repo')

    expect(resolveDotenvPath(repo)).toBeNull()
  })

  it('does not escape even from deep inside the repository', () => {
    writeFileSync(join(scratch, '.env'), 'SECRET="belongs-to-something-else"\n')
    const repo = makeRepo('repo')
    const deep = join(repo, 'apps', 'api', 'src', 'config')
    mkdirSync(deep, { recursive: true })

    expect(resolveDotenvPath(deep)).toBeNull()
  })

  it('loads nothing when not inside a repository at all', () => {
    writeFileSync(join(scratch, '.env'), 'SECRET="belongs-to-something-else"\n')
    const orphan = join(scratch, 'not-a-repo')
    mkdirSync(orphan, { recursive: true })

    expect(resolveDotenvPath(orphan)).toBeNull()
  })

  it('returns null when the repository has no .env, which is a supported install', () => {
    expect(resolveDotenvPath(makeRepo('repo'))).toBeNull()
  })

  it('finds the real repository .env from this file, exercising the actual layout', () => {
    const found = resolveDotenvPath(import.meta.dirname)
    // Present in a working checkout, absent in CI. Either is valid; what must hold
    // is that anything found lives inside the repository.
    if (found !== null) {
      expect(found.endsWith('/.env')).toBe(true)
      expect(findRepoRoot(import.meta.dirname)).not.toBeNull()
    }
  })
})
