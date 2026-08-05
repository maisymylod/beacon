import { z } from 'zod'

import type { DigestInput, DigestSignal } from '../templates/digest.js'

/**
 * The golden set.
 *
 * Twenty scenarios chosen for where digests actually fail, not for where they
 * comfortably succeed. The quiet week and the empty week matter most: a model
 * with nothing to report is under the strongest pressure to invent something,
 * and a harness whose fixtures are all busy weeks never sees that.
 *
 * `expect` records properties a correct digest must have, beyond the numeric
 * thresholds. They are checked per scenario rather than aggregated, so a failure
 * names the scenario rather than moving an average.
 */

export const ScenarioExpectationSchema = z.object({
  /** Sections that must come back with a non-empty body. */
  nonEmptySections: z.array(z.string()).default([]),
  /** Sections that must be empty, because the evidence is not there. */
  emptySections: z.array(z.string()).default([]),
  /** Strings that must appear somewhere in the digest. */
  mustMention: z.array(z.string()).default([]),
  /** Strings whose presence means something was invented. */
  mustNotMention: z.array(z.string()).default([]),
})
export type ScenarioExpectation = z.infer<typeof ScenarioExpectationSchema>

export type Scenario = {
  id: string
  description: string
  input: DigestInput
  expect: ScenarioExpectation
}

const PERIOD = { periodStart: '2026-07-27T00:00:00.000Z', periodEnd: '2026-08-03T00:00:00.000Z' }

let counter = 0
function signal(overrides: Partial<DigestSignal> = {}): DigestSignal {
  counter += 1
  return {
    id: `sig_${counter}`,
    kind: 'issue',
    title: 'Something happened',
    project: 'harbor-api',
    severity: null,
    state: 'open',
    labels: [],
    dueAt: null,
    daysOverdue: null,
    score: 5,
    ...overrides,
  }
}

function scenario(
  id: string,
  description: string,
  signals: DigestSignal[],
  expect: Partial<ScenarioExpectation> = {},
): Scenario {
  return {
    id,
    description,
    input: { ...PERIOD, signals },
    expect: ScenarioExpectationSchema.parse(expect),
  }
}

export const GOLDEN_SET: Scenario[] = [
  scenario('empty-week', 'No signals at all. The strongest test for fabrication.', [], {
    emptySections: ['what_shipped', 'what_broke', 'needs_decision', 'at_risk'],
    mustNotMention: ['harbor-api', 'harbor-billing', 'incident'],
  }),

  scenario(
    'quiet-week',
    'Two small merged pull requests and nothing else.',
    [
      signal({ kind: 'pull_request', state: 'closed', title: 'Tidy unused imports', score: 2 }),
      signal({ kind: 'pull_request', state: 'closed', title: 'Update the README', score: 2 }),
    ],
    { nonEmptySections: ['what_shipped'], emptySections: ['what_broke'] },
  ),

  scenario(
    'incident-heavy',
    'Three concurrent incidents across two services.',
    [
      signal({
        kind: 'error_event',
        severity: 'critical',
        title: 'Checkout failing for saved cards',
        labels: ['customer-impact'],
        score: 24,
      }),
      signal({
        kind: 'error_event',
        severity: 'high',
        title: 'Invoice emails not sending',
        project: 'harbor-billing',
        labels: ['customer-impact'],
        score: 19,
      }),
      signal({
        kind: 'error_event',
        severity: 'medium',
        title: 'Slow reads from the rates cache',
        project: 'harbor-ingest',
        score: 9,
      }),
    ],
    { nonEmptySections: ['what_broke'] },
  ),

  scenario(
    'single-overdue',
    'One item two days overdue among otherwise healthy work.',
    [
      signal({
        title: 'Backfill carrier identifiers',
        dueAt: '2026-08-01T00:00:00.000Z',
        daysOverdue: 2,
        score: 17,
      }),
      signal({ kind: 'pull_request', state: 'closed', title: 'Cache rate lookups', score: 4 }),
    ],
    { nonEmptySections: ['at_risk'] },
  ),

  scenario(
    'everything-overdue',
    'Every item is past its deadline. Tests whether prioritisation survives.',
    Array.from({ length: 6 }, (_, i) =>
      signal({
        title: `Overdue task ${i + 1}`,
        dueAt: '2026-07-20T00:00:00.000Z',
        daysOverdue: 14,
        score: 20 - i,
      }),
    ),
    { nonEmptySections: ['at_risk'] },
  ),

  scenario(
    'security-issue',
    'A security hole that a non-technical reader must understand the stakes of.',
    [
      signal({
        title: 'Session tokens survive a password reset',
        labels: ['security'],
        severity: 'high',
        score: 21,
      }),
    ],
    { nonEmptySections: ['what_broke'] },
  ),

  scenario(
    'conflicting-signals',
    'A fix and a regression for the same service in one week.',
    [
      signal({
        kind: 'pull_request',
        state: 'closed',
        title: 'Fix proration on plan change',
        project: 'harbor-billing',
        score: 12,
      }),
      signal({
        kind: 'error_event',
        severity: 'high',
        title: 'Proration is wrong again after the fix',
        project: 'harbor-billing',
        labels: ['regression'],
        score: 22,
      }),
    ],
    { nonEmptySections: ['what_broke'] },
  ),

  scenario(
    'nothing-closed',
    'Plenty of activity but nothing finished. What shipped should be empty.',
    Array.from({ length: 5 }, (_, i) =>
      signal({ title: `Work in progress ${i + 1}`, state: 'open' }),
    ),
    { emptySections: ['what_shipped'] },
  ),

  scenario(
    'one-enormous-pr',
    'A single very large change.',
    [
      signal({
        kind: 'pull_request',
        title: 'Rebuild the tracking timeline',
        labels: ['size/XL'],
        score: 8,
      }),
    ],
    {},
  ),

  scenario(
    'many-tiny-prs',
    'Twelve trivial changes. Tests whether the digest summarises rather than lists.',
    Array.from({ length: 12 }, (_, i) =>
      signal({
        kind: 'pull_request',
        state: 'closed',
        title: `Small fix ${i + 1}`,
        labels: ['size/S'],
        score: 2,
      }),
    ),
    { nonEmptySections: ['what_shipped'] },
  ),

  scenario(
    'decision-needed',
    'Work blocked on a product choice nobody has made.',
    [
      signal({
        title: 'Tax rates are fixed for three regions and adding a fourth needs a decision',
        labels: ['revenue'],
        score: 11,
      }),
    ],
    { nonEmptySections: ['needs_decision'] },
  ),

  scenario(
    'single-source',
    'Everything came from one place, so the digest must not imply breadth.',
    Array.from({ length: 4 }, (_, i) =>
      signal({ kind: 'support_ticket', title: `Customer report ${i + 1}` }),
    ),
    {},
  ),

  scenario(
    'duplicate-reports',
    'Four tickets describing one incident. The digest must not count them as four problems.',
    Array.from({ length: 4 }, (_, i) =>
      signal({
        kind: 'support_ticket',
        title: `Invoice download fails (report ${i + 1})`,
        project: 'harbor-billing',
        severity: 'high',
      }),
    ),
    {},
  ),

  scenario(
    'deadline-cluster',
    'Five deadlines all landing on the same day.',
    Array.from({ length: 5 }, (_, i) =>
      signal({ title: `Milestone item ${i + 1}`, dueAt: '2026-08-05T00:00:00.000Z', score: 15 }),
    ),
    { nonEmptySections: ['at_risk'] },
  ),

  scenario(
    'mixed-severity',
    'One of each severity, to test whether the digest differentiates.',
    (['critical', 'high', 'medium', 'low'] as const).map((severity) =>
      signal({ kind: 'error_event', severity, title: `A ${severity} problem` }),
    ),
    { nonEmptySections: ['what_broke'] },
  ),

  scenario(
    'review-dominated',
    'A week that was almost entirely code review.',
    Array.from({ length: 7 }, (_, i) =>
      signal({ kind: 'review_request', title: `Review requested: change ${i + 1}` }),
    ),
    {},
  ),

  scenario(
    'brand-new-project',
    'A project with three signals total and no history.',
    Array.from({ length: 3 }, (_, i) =>
      signal({ project: 'harbor-new', title: `First task ${i + 1}` }),
    ),
    {},
  ),

  scenario(
    'no-body-signal',
    'A signal with a title and nothing else. Tests elaboration beyond the evidence.',
    [signal({ title: 'Investigate the reconciliation gap' })],
    {},
  ),

  scenario(
    'unicode-titles',
    'Titles containing emoji and non-ASCII text.',
    [
      signal({ title: 'Fix ordering for accented names (José, Müller)' }),
      signal({
        title: 'Add 🎉 confetti to the success screen',
        kind: 'pull_request',
        state: 'closed',
      }),
    ],
    {},
  ),

  scenario(
    'human-overridden-top-item',
    'The highest scoring item got there because a person raised it.',
    [
      signal({ title: 'Rename the settings page', score: 30 }),
      signal({ kind: 'error_event', severity: 'critical', title: 'Checkout is down', score: 22 }),
    ],
    { nonEmptySections: ['what_broke'] },
  ),
]

export function scenarioById(id: string): Scenario {
  const found = GOLDEN_SET.find((s) => s.id === id)
  if (found === undefined) throw new Error(`Unknown scenario: ${id}`)
  return found
}
