import { describe, expect, it } from 'vitest'

import { createFakeClock } from '../lib/clock.js'
import {
  advanceCursor,
  createGitHubSource,
  formatCursor,
  parseCursor,
  type OctokitLike,
} from './github.js'
import { severityFromLabels } from './github-payload.js'
import type { SyncContext } from './types.js'

const ctx: SyncContext = { clock: createFakeClock(), log: () => undefined }

const issue = {
  number: 412,
  title: 'Checkout returns 500 for saved cards',
  body: 'Reported by three accounts.',
  html_url: 'https://github.test/acme/api/issues/412',
  state: 'open',
  user: { login: 'rking' },
  labels: [{ name: 'customer-impact' }, 'p1'],
  milestone: { due_on: '2026-08-12T00:00:00Z' },
  created_at: '2026-08-01T09:00:00Z',
  updated_at: '2026-08-02T09:00:00Z',
}

const pull = {
  number: 921,
  title: 'Add idempotency keys',
  body: null,
  html_url: 'https://github.test/acme/api/pull/921',
  state: 'open',
  user: { login: 'tvarga' },
  labels: [{ name: 'size/M' }],
  milestone: null,
  created_at: '2026-08-03T09:00:00Z',
  updated_at: '2026-08-04T09:00:00Z',
  requested_reviewers: [{ login: 'mchen' }, { login: 'dmoreau' }],
  additions: 200,
  deletions: 40,
}

function fakeOctokit(pages: Record<string, unknown[]>): OctokitLike {
  return {
    request: (route: string, params: Record<string, unknown>) => {
      const kind = route.includes('issues') ? 'issues' : 'pulls'
      const key = `${String(params.repo)}:${kind}:${String(params.page)}`
      return Promise.resolve({ data: pages[key] ?? [] })
    },
  }
}

describe('cursor arithmetic', () => {
  it('starts at the first repository, first kind, first page', () => {
    expect(parseCursor(null)).toEqual({ repoIndex: 0, kindIndex: 0, page: 1 })
  })

  it('round trips', () => {
    expect(parseCursor(formatCursor({ repoIndex: 2, kindIndex: 1, page: 7 }))).toEqual({
      repoIndex: 2,
      kindIndex: 1,
      page: 7,
    })
  })

  it.each(['', 'nonsense', '1:2', '1:2:3:4', '-1:0:1', '0:0:0'])(
    'rejects the malformed cursor %o instead of silently restarting',
    (cursor) => {
      expect(() => parseCursor(cursor)).toThrow(/Malformed GitHub cursor/)
    },
  )

  it('advances the page while pages are full', () => {
    expect(advanceCursor({ repoIndex: 0, kindIndex: 0, page: 1 }, true, 2)).toEqual({
      repoIndex: 0,
      kindIndex: 0,
      page: 2,
    })
  })

  it('moves to the next kind when a page is short', () => {
    expect(advanceCursor({ repoIndex: 0, kindIndex: 0, page: 3 }, false, 2)).toEqual({
      repoIndex: 0,
      kindIndex: 1,
      page: 1,
    })
  })

  it('moves to the next repository when kinds are exhausted', () => {
    expect(advanceCursor({ repoIndex: 0, kindIndex: 1, page: 2 }, false, 2)).toEqual({
      repoIndex: 1,
      kindIndex: 0,
      page: 1,
    })
  })

  it('finishes when the last repository is exhausted', () => {
    expect(advanceCursor({ repoIndex: 1, kindIndex: 1, page: 1 }, false, 2)).toBeNull()
  })
})

describe('fetchPage', () => {
  it('walks repositories and kinds to exhaustion', async () => {
    const source = createGitHubSource({
      token: 't',
      repos: ['acme/api'],
      perPage: 2,
      octokit: fakeOctokit({ 'api:issues:1': [issue], 'api:pulls:1': [pull] }),
    })

    const first = await source.fetchPage!(null, ctx)
    expect(first.items).toHaveLength(1)
    expect(first.nextCursor).toBe('0:1:1')

    const second = await source.fetchPage!(first.nextCursor, ctx)
    // One pull request plus one review request per requested reviewer.
    expect(second.items).toHaveLength(3)
    expect(second.nextCursor).toBeNull()
  })

  it('skips pull requests returned by the issues endpoint', async () => {
    const source = createGitHubSource({
      token: 't',
      repos: ['acme/api'],
      perPage: 10,
      octokit: fakeOctokit({
        'api:issues:1': [issue, { ...issue, number: 999, pull_request: { url: 'x' } }],
      }),
    })

    const page = await source.fetchPage!(null, ctx)
    // Otherwise every pull request would be ingested twice, once as an issue.
    expect(page.items).toHaveLength(1)
  })

  it('returns nothing when no repositories are configured', async () => {
    const source = createGitHubSource({ token: 't', repos: [], octokit: fakeOctokit({}) })
    expect(await source.fetchPage!(null, ctx)).toEqual({ items: [], nextCursor: null })
  })

  it('stops cleanly when a cursor outlives the repository it referred to', async () => {
    const source = createGitHubSource({ token: 't', repos: ['acme/api'], octokit: fakeOctokit({}) })
    expect(await source.fetchPage!('9:0:1', ctx)).toEqual({ items: [], nextCursor: null })
  })
})

describe('normalize', () => {
  const source = createGitHubSource({ token: 't', repos: ['acme/api'], octokit: fakeOctokit({}) })

  it('maps an issue', () => {
    const normalized = source.normalize({
      payload: { kind: 'issue', repo: 'acme/api', payload: issue },
    })

    expect(normalized).toMatchObject({
      source: 'github',
      sourceId: 'acme/api#412',
      idempotencyKey: 'github:acme/api#412',
      kind: 'issue',
      state: 'open',
      author: 'rking',
      project: 'acme/api',
      severity: 'high',
      diffSize: null,
    })
    expect(normalized.labels).toEqual(['customer-impact', 'p1'])
    expect(normalized.dueAt).toBe('2026-08-12T00:00:00.000Z')
  })

  it('maps a pull request and sums the diff', () => {
    const normalized = source.normalize({
      payload: { kind: 'pull_request', repo: 'acme/api', payload: pull },
    })
    expect(normalized.kind).toBe('pull_request')
    expect(normalized.diffSize).toBe(240)
    expect(normalized.dueAt).toBeNull()
  })

  // Two reviewers on one pull request are two distinct blocked people, so they must
  // not collapse onto a single key.
  it('keys review requests per reviewer', () => {
    const first = source.normalize({
      payload: { kind: 'review_request', repo: 'acme/api', payload: pull, reviewer: 'mchen' },
    })
    const second = source.normalize({
      payload: { kind: 'review_request', repo: 'acme/api', payload: pull, reviewer: 'dmoreau' },
    })

    expect(first.idempotencyKey).toBe('github:acme/api#921:review:mchen')
    expect(second.idempotencyKey).toBe('github:acme/api#921:review:dmoreau')
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey)
    expect(first.author).toBe('mchen')
  })

  it('derives a key from origin fields only, so it is stable across syncs', () => {
    const raw = { payload: { kind: 'issue', repo: 'acme/api', payload: issue } }
    expect(source.idempotencyKey(raw)).toBe(source.idempotencyKey(raw))
    expect(source.idempotencyKey(raw)).toBe('github:acme/api#412')
  })

  it('treats a merged pull request as closed', () => {
    const normalized = source.normalize({
      payload: { kind: 'pull_request', repo: 'acme/api', payload: { ...pull, state: 'merged' } },
    })
    expect(normalized.state).toBe('closed')
  })

  it('rejects a payload that is not a GitHub item', () => {
    expect(() => source.normalize({ payload: { random: true } })).toThrow(/Not a GitHub payload/)
  })

  it('survives a missing author, which older data does have', () => {
    const normalized = source.normalize({
      payload: { kind: 'issue', repo: 'acme/api', payload: { ...issue, user: null } },
    })
    expect(normalized.author).toBeNull()
  })
})

describe('severityFromLabels', () => {
  it.each([
    [['p0'], 'critical'],
    [['severity:critical'], 'critical'],
    [['sev2'], 'high'],
    [['Medium'], 'medium'],
    [['p3'], 'low'],
  ])('maps %o to %s', (labels, expected) => {
    expect(severityFromLabels(labels)).toBe(expected)
  })

  // A guessed severity silently distorts the ranking, so anything unrecognised
  // stays null and lets the derivation rules fall back to their own default.
  it('returns null for labels it does not recognise', () => {
    expect(severityFromLabels(['needs-triage', 'good first issue'])).toBeNull()
    expect(severityFromLabels([])).toBeNull()
  })

  it('prefers the highest severity present', () => {
    expect(severityFromLabels(['low', 'critical'])).toBe('critical')
  })
})
