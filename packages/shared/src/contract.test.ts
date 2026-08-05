import { describe, expect, it } from 'vitest'

import { EVAL_THRESHOLDS, FaithfulnessMetricSchema } from './evals.js'
import { MAX_TOTAL_SCORE, MIN_EFFORT } from './primitives.js'
import { ScoreRequestSchema } from './score.js'
import { SignalEstimateInputSchema, SignalSchema } from './signal.js'
import { SseEventSchema } from './sse.js'

const validSignal = {
  id: 'sig_1',
  source: 'mock',
  sourceId: 'harbor-api#412',
  idempotencyKey: 'mock:harbor-api#412',
  kind: 'issue',
  title: 'Checkout returns 500 for saved cards',
  body: null,
  url: 'https://example.test/harbor/api/issues/412',
  state: 'open',
  author: 'rking',
  project: 'harbor-api',
  labels: ['customer-impact'],
  severity: 'high',
  diffSize: null,
  dueAt: null,
  sourceCreatedAt: '2026-08-01T09:00:00.000Z',
  sourceUpdatedAt: '2026-08-02T09:00:00.000Z',
  ingestedAt: '2026-08-02T10:00:00.000Z',
}

describe('SignalSchema', () => {
  it('accepts a well formed signal', () => {
    expect(SignalSchema.parse(validSignal).title).toBe(validSignal.title)
  })

  it('rejects an unknown source rather than coercing it', () => {
    const result = SignalSchema.safeParse({ ...validSignal, source: 'jira' })
    expect(result.success).toBe(false)
  })

  it('rejects an unknown kind, which is what stops a bad TEXT column reaching the engine', () => {
    const result = SignalSchema.safeParse({ ...validSignal, kind: 'discussion' })
    expect(result.success).toBe(false)
  })

  it('requires timestamps to be ISO 8601', () => {
    const result = SignalSchema.safeParse({ ...validSignal, sourceCreatedAt: '2026-08-01' })
    expect(result.success).toBe(false)
  })

  it('distinguishes a null due date from an absent one', () => {
    expect(SignalSchema.parse({ ...validSignal, dueAt: null }).dueAt).toBeNull()
    const missing = SignalSchema.safeParse({ ...validSignal, dueAt: undefined })
    expect(missing.success).toBe(false)
  })
})

describe('SignalEstimateInputSchema', () => {
  it('rejects an empty patch body', () => {
    expect(SignalEstimateInputSchema.safeParse({}).success).toBe(false)
  })

  it('accepts a single field', () => {
    expect(SignalEstimateInputSchema.safeParse({ effort: 5 }).success).toBe(true)
  })

  it('rejects components outside 0..10 at the edge rather than in the engine', () => {
    expect(SignalEstimateInputSchema.safeParse({ businessValue: 11 }).success).toBe(false)
    expect(SignalEstimateInputSchema.safeParse({ businessValue: -1 }).success).toBe(false)
  })

  it('allows an explicit null to clear an override back to derived', () => {
    expect(SignalEstimateInputSchema.safeParse({ effort: null }).success).toBe(true)
  })
})

describe('ScoreRequestSchema', () => {
  const item = {
    id: 'sig_1',
    kind: 'issue',
    state: 'open',
    labels: [],
    severity: null,
    dueAt: null,
    sourceCreatedAt: '2026-08-01T09:00:00.000Z',
    sourceUpdatedAt: '2026-08-01T09:00:00.000Z',
    diffSize: null,
    override: null,
  }

  it('treats `now` as optional, so callers may inject a clock', () => {
    expect(ScoreRequestSchema.safeParse({ items: [item] }).success).toBe(true)
    expect(
      ScoreRequestSchema.safeParse({ items: [item], now: '2026-08-05T00:00:00.000Z' }).success,
    ).toBe(true)
  })

  it('caps batch size so one request cannot stall the engine', () => {
    const items = Array.from({ length: 1001 }, (_, i) => ({ ...item, id: `sig_${i}` }))
    expect(ScoreRequestSchema.safeParse({ items }).success).toBe(false)
  })

  it('accepts a partial override', () => {
    const result = ScoreRequestSchema.safeParse({ items: [{ ...item, override: { effort: 2 } }] })
    expect(result.success).toBe(true)
  })
})

describe('FaithfulnessMetricSchema', () => {
  it('keeps the deterministic and model-assisted layers separate', () => {
    const parsed = FaithfulnessMetricSchema.parse({
      deterministic: { score: 1, checkedTokens: 12, ungroundedTokens: [] },
      claimLevel: null,
    })
    expect(parsed.claimLevel).toBeNull()
    expect(parsed.deterministic.score).toBe(1)
  })

  it('forces the model-assisted layer to be labelled as such', () => {
    const result = FaithfulnessMetricSchema.safeParse({
      deterministic: { score: 1, checkedTokens: 1, ungroundedTokens: [] },
      claimLevel: { score: 0.9, claims: [], modelAssisted: false },
    })
    expect(result.success).toBe(false)
  })
})

describe('SseEventSchema', () => {
  it('parses each event in the streaming contract', () => {
    expect(SseEventSchema.safeParse({ event: 'start', data: { id: 'd_1' } }).success).toBe(true)
    expect(SseEventSchema.safeParse({ event: 'token', data: { text: 'hi' } }).success).toBe(true)
    expect(
      SseEventSchema.safeParse({ event: 'done', data: { id: 'd_1', usage: null } }).success,
    ).toBe(true)
    expect(
      SseEventSchema.safeParse({
        event: 'error',
        data: { code: 'upstream_timeout', message: 'timed out', retryable: true },
      }).success,
    ).toBe(true)
  })

  it('rejects an unnamed event', () => {
    expect(SseEventSchema.safeParse({ event: 'data', data: {} }).success).toBe(false)
  })

  it('requires errors to state whether a retry is honest', () => {
    const result = SseEventSchema.safeParse({
      event: 'error',
      data: { code: 'bad_request', message: 'nope' },
    })
    expect(result.success).toBe(false)
  })
})

describe('documented constants', () => {
  it('matches the ceiling stated in SPEC section 6', () => {
    const maxCostOfDelay = 30
    const maxOverdueMultiplier = 4
    expect((maxCostOfDelay / MIN_EFFORT) * maxOverdueMultiplier).toBe(MAX_TOTAL_SCORE)
  })

  it('gates on deterministic metrics only, never the judge', () => {
    expect(Object.keys(EVAL_THRESHOLDS)).toEqual([
      'maxFkGrade',
      'maxJargonDensity',
      'minFaithfulnessDeterministic',
    ])
  })
})
