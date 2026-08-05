import type { NormalizedSignal } from '@beacon/shared'
import { Octokit } from '@octokit/rest'
import { retry } from '@octokit/plugin-retry'
import { throttling } from '@octokit/plugin-throttling'
import { z } from 'zod'

import type { Page, RawSignal, SignalSource, SyncContext } from './types.js'
import { NormalizeError } from './types.js'
import {
  dueAtFrom,
  GitHubIssueSchema,
  GitHubPullSchema,
  labelNames,
  normalizeState,
  severityFromLabels,
  toIso,
} from './github-payload.js'

/**
 * The GitHub source: issues, pull requests, and review requests.
 *
 * Pagination is a cursor of `repoIndex:kindIndex:page`, persisted on SyncRun after
 * each page. A sync killed halfway resumes at the page it had reached rather than
 * restarting from the first repository, which on a large account is the difference
 * between a resumable job and one that can never finish inside a rate limit.
 *
 * Rate limiting is handled by Octokit's throttling and retry plugins. Both callbacks
 * return true to retry a bounded number of times and then give up, so a sustained
 * limit ends the sync rather than looping forever. Secondary limits are treated more
 * conservatively than primary ones because they signal abuse detection, where
 * retrying aggressively is what caused the problem.
 *
 * `diffSize` is deliberately left null here. The list endpoints do not include
 * additions or deletions, so populating it would mean one extra request per pull
 * request, and the effort heuristic already prefers explicit size labels. Spending
 * the rate limit on a field that is usually overridden anyway is a poor trade.
 */

const MAX_RATE_LIMIT_RETRIES = 3

const BeaconOctokit = Octokit.plugin(throttling, retry)

export type GitHubSourceOptions = {
  token: string
  repos: string[]
  perPage?: number
  /** Injectable so tests can drive a fake transport instead of the network. */
  octokit?: OctokitLike
}

/** The narrow slice of Octokit this adapter uses, so tests can substitute it. */
export type OctokitLike = {
  request: (route: string, params: Record<string, unknown>) => Promise<{ data: unknown }>
}

type Kind = 'issues' | 'pulls'
const KINDS: Kind[] = ['issues', 'pulls']

type Cursor = { repoIndex: number; kindIndex: number; page: number }

export function parseCursor(cursor: string | null): Cursor {
  if (cursor === null) return { repoIndex: 0, kindIndex: 0, page: 1 }

  const parts = cursor.split(':')
  const [repoIndex, kindIndex, page] = parts.map((p) => Number.parseInt(p, 10))

  if (
    parts.length !== 3 ||
    repoIndex === undefined ||
    kindIndex === undefined ||
    page === undefined ||
    !Number.isInteger(repoIndex) ||
    !Number.isInteger(kindIndex) ||
    !Number.isInteger(page) ||
    repoIndex < 0 ||
    kindIndex < 0 ||
    page < 1
  ) {
    throw new Error(`Malformed GitHub cursor: ${cursor}`)
  }

  return { repoIndex, kindIndex, page }
}

export function formatCursor(cursor: Cursor): string {
  return `${cursor.repoIndex}:${cursor.kindIndex}:${cursor.page}`
}

/**
 * Advances to the next position. A short page means the current kind is exhausted,
 * so move to the next kind, and when kinds run out, to the next repository.
 */
export function advanceCursor(
  current: Cursor,
  pageWasFull: boolean,
  repoCount: number,
): Cursor | null {
  if (pageWasFull) return { ...current, page: current.page + 1 }

  const nextKind = current.kindIndex + 1
  if (nextKind < KINDS.length) return { repoIndex: current.repoIndex, kindIndex: nextKind, page: 1 }

  const nextRepo = current.repoIndex + 1
  if (nextRepo < repoCount) return { repoIndex: nextRepo, kindIndex: 0, page: 1 }

  return null
}

const RawItemSchema = z.object({
  kind: z.enum(['issue', 'pull_request', 'review_request']),
  repo: z.string(),
  payload: z.unknown(),
  reviewer: z.string().optional(),
})
type RawItem = z.infer<typeof RawItemSchema>

function isRawItem(value: unknown): value is RawItem {
  return RawItemSchema.safeParse(value).success
}

export function createGitHubSource(options: GitHubSourceOptions): SignalSource {
  const perPage = options.perPage ?? 50
  const client: OctokitLike = options.octokit ?? buildOctokit(options.token)

  return {
    id: 'github',
    mode: 'pull',

    async fetchPage(cursor: string | null, ctx: SyncContext): Promise<Page<RawSignal>> {
      if (options.repos.length === 0) return { items: [], nextCursor: null }

      const position = parseCursor(cursor)
      const repo = options.repos[position.repoIndex]
      const kind = KINDS[position.kindIndex]

      // A cursor can outlive a configuration change that shortened the repo list.
      if (repo === undefined || kind === undefined) return { items: [], nextCursor: null }

      const [owner, name] = repo.split('/')
      if (owner === undefined || name === undefined) {
        throw new Error(`Malformed repository reference: ${repo}`)
      }

      const route =
        kind === 'issues' ? 'GET /repos/{owner}/{repo}/issues' : 'GET /repos/{owner}/{repo}/pulls'
      const response = await client.request(route, {
        owner,
        repo: name,
        state: 'all',
        per_page: perPage,
        page: position.page,
        sort: 'updated',
        direction: 'desc',
      })

      const rows = Array.isArray(response.data) ? response.data : []
      ctx.log('github page fetched', { repo, kind, page: position.page, count: rows.length })

      const items: RawSignal[] = []

      for (const row of rows) {
        if (kind === 'issues') {
          const issue = GitHubIssueSchema.parse(row)
          // The issues endpoint returns pull requests too. They are collected from
          // the pulls endpoint instead, which carries reviewer information.
          if (issue.pull_request !== undefined) continue
          items.push({ payload: { kind: 'issue', repo, payload: issue } satisfies RawItem })
        } else {
          const pull = GitHubPullSchema.parse(row)
          items.push({ payload: { kind: 'pull_request', repo, payload: pull } satisfies RawItem })

          // A review request is its own signal: it blocks a named person, and its
          // urgency grows with age independently of the pull request's own priority.
          for (const reviewer of pull.requested_reviewers) {
            items.push({
              payload: {
                kind: 'review_request',
                repo,
                payload: pull,
                reviewer: reviewer.login,
              } satisfies RawItem,
            })
          }
        }
      }

      const next = advanceCursor(position, rows.length === perPage, options.repos.length)
      return { items, nextCursor: next === null ? null : formatCursor(next) }
    },

    idempotencyKey(raw: RawSignal): string {
      if (!isRawItem(raw.payload)) throw new NormalizeError('Not a GitHub payload')
      const item = raw.payload
      const number = extractNumber(item)

      // Stable identity from origin fields only. A review request is keyed by the
      // reviewer as well, so two reviewers on one pull request stay distinct.
      return item.kind === 'review_request'
        ? `github:${item.repo}#${number}:review:${item.reviewer ?? 'unknown'}`
        : `github:${item.repo}#${number}`
    },

    normalize(raw: RawSignal): NormalizedSignal {
      if (!isRawItem(raw.payload)) throw new NormalizeError('Not a GitHub payload')
      const item = raw.payload

      if (item.kind === 'issue') {
        const issue = GitHubIssueSchema.parse(item.payload)
        const labels = labelNames(issue.labels)

        return {
          source: 'github',
          sourceId: `${item.repo}#${issue.number}`,
          idempotencyKey: `github:${item.repo}#${issue.number}`,
          kind: 'issue',
          title: issue.title,
          body: issue.body ?? null,
          url: issue.html_url,
          state: normalizeState(issue.state),
          author: issue.user?.login ?? null,
          project: item.repo,
          labels,
          severity: severityFromLabels(labels),
          diffSize: null,
          dueAt: dueAtFrom(issue.milestone),
          sourceCreatedAt: toIso(issue.created_at),
          sourceUpdatedAt: toIso(issue.updated_at),
        }
      }

      const pull = GitHubPullSchema.parse(item.payload)
      const labels = labelNames(pull.labels)
      const diffSize =
        pull.additions === undefined || pull.deletions === undefined
          ? null
          : pull.additions + pull.deletions

      if (item.kind === 'review_request') {
        const reviewer = item.reviewer ?? 'unknown'
        return {
          source: 'github',
          sourceId: `${item.repo}#${pull.number}:review:${reviewer}`,
          idempotencyKey: `github:${item.repo}#${pull.number}:review:${reviewer}`,
          kind: 'review_request',
          title: `Review requested: ${pull.title}`,
          body: pull.body ?? null,
          url: pull.html_url,
          state: normalizeState(pull.state),
          author: reviewer,
          project: item.repo,
          labels,
          severity: severityFromLabels(labels),
          diffSize,
          dueAt: dueAtFrom(pull.milestone),
          sourceCreatedAt: toIso(pull.created_at),
          sourceUpdatedAt: toIso(pull.updated_at),
        }
      }

      return {
        source: 'github',
        sourceId: `${item.repo}#${pull.number}`,
        idempotencyKey: `github:${item.repo}#${pull.number}`,
        kind: 'pull_request',
        title: pull.title,
        body: pull.body ?? null,
        url: pull.html_url,
        state: normalizeState(pull.state),
        author: pull.user?.login ?? null,
        project: item.repo,
        labels,
        severity: severityFromLabels(labels),
        diffSize,
        dueAt: dueAtFrom(pull.milestone),
        sourceCreatedAt: toIso(pull.created_at),
        sourceUpdatedAt: toIso(pull.updated_at),
      }
    },
  }
}

function extractNumber(item: RawItem): number {
  const parsed = z.object({ number: z.number() }).safeParse(item.payload)
  if (!parsed.success) throw new NormalizeError('GitHub payload has no number')
  return parsed.data.number
}

function buildOctokit(token: string): OctokitLike {
  return new BeaconOctokit({
    auth: token,
    throttle: {
      onRateLimit: (retryAfter: number, _options: unknown, _octokit: unknown, retryCount: number) =>
        retryCount < MAX_RATE_LIMIT_RETRIES,
      // A secondary limit means abuse detection tripped. Retrying hard is what
      // caused it, so this gets one attempt rather than three.
      onSecondaryRateLimit: (
        _retryAfter: number,
        _options: unknown,
        _octokit: unknown,
        retryCount: number,
      ) => retryCount < 1,
    },
  })
}
