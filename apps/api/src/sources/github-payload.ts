import { z } from 'zod'

/**
 * GitHub payloads are parsed through zod rather than trusted as typed responses.
 *
 * The REST types describe what the API documents, not what a given instance
 * actually returns, and fields that are documented as present do go missing on
 * older data and on GitHub Enterprise. Parsing at the boundary means a surprising
 * payload dead-letters with a readable message naming the field, instead of
 * throwing on undefined three layers into normalisation.
 *
 * Unknown fields are ignored, so GitHub adding to the response never breaks ingest.
 */

const GitHubUser = z.object({ login: z.string() }).nullable()

const GitHubLabel = z.union([z.string(), z.object({ name: z.string() })])

const GitHubMilestone = z
  .object({
    due_on: z.string().nullable().optional(),
  })
  .nullable()
  .optional()

export const GitHubIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  state: z.string(),
  user: GitHubUser.optional(),
  labels: z.array(GitHubLabel).default([]),
  milestone: GitHubMilestone,
  created_at: z.string(),
  updated_at: z.string(),
  /** Present on an issues-endpoint item that is really a pull request. */
  pull_request: z.object({}).loose().optional(),
})
export type GitHubIssue = z.infer<typeof GitHubIssueSchema>

export const GitHubPullSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  user: GitHubUser.optional(),
  labels: z.array(GitHubLabel).default([]),
  milestone: GitHubMilestone,
  created_at: z.string(),
  updated_at: z.string(),
  requested_reviewers: z.array(z.object({ login: z.string() })).default([]),
  additions: z.number().optional(),
  deletions: z.number().optional(),
})
export type GitHubPull = z.infer<typeof GitHubPullSchema>

export function labelNames(labels: z.infer<typeof GitHubLabel>[]): string[] {
  return labels.map((label) => (typeof label === 'string' ? label : label.name))
}

/**
 * GitHub has no severity field, so it is inferred from labels using the
 * conventions teams actually use. Anything unrecognised stays null rather than
 * being guessed, because a wrong severity silently distorts the ranking.
 */
export function severityFromLabels(
  labels: string[],
): 'critical' | 'high' | 'medium' | 'low' | null {
  const normalized = labels.map((l) => l.toLowerCase().replace(/^severity[:/-]\s*/, ''))

  if (normalized.some((l) => l === 'critical' || l === 'p0' || l === 'sev1')) return 'critical'
  if (normalized.some((l) => l === 'high' || l === 'p1' || l === 'sev2')) return 'high'
  if (normalized.some((l) => l === 'medium' || l === 'p2' || l === 'sev3')) return 'medium'
  if (normalized.some((l) => l === 'low' || l === 'p3' || l === 'sev4')) return 'low'
  return null
}

export function dueAtFrom(milestone: GitHubIssue['milestone']): string | null {
  const due = milestone?.due_on
  if (due === null || due === undefined) return null
  const parsed = new Date(due)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

/** GitHub uses "open" and "closed"; anything else (for example "merged") is closed. */
export function normalizeState(state: string): 'open' | 'closed' {
  return state === 'open' ? 'open' : 'closed'
}

export function toIso(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new Error(`Unparseable timestamp: ${value}`)
  return parsed.toISOString()
}
