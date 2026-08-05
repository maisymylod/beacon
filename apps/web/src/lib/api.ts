import {
  ProblemSchema,
  ScoreBreakdownSchema,
  SignalSchema,
  type Problem,
  type ScoreBreakdown,
  type Signal,
} from '@beacon/shared'
import { z } from 'zod'

/**
 * The API client.
 *
 * Responses are parsed against the shared schemas rather than cast. The API is
 * a separate deployable that can be rolled independently, so a version skew is
 * an ordinary state, and it should surface as a clear error rather than as
 * `undefined` rendering into the page as "NaN".
 */

const BASE = '/api'

export class ApiProblem extends Error {
  override readonly name = 'ApiProblem'
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title)
  }

  /** Whether offering the user a retry button would be honest. */
  get retryable(): boolean {
    return this.problem.retryable
  }
}

async function request<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`)
  } catch {
    // A network-level failure has no server response to turn into a problem
    // document, so one is synthesised with the same shape the rest of the UI
    // already knows how to render.
    throw new ApiProblem({
      type: 'about:blank#offline',
      title: 'Cannot reach the API',
      status: 0,
      detail: 'The Beacon API is not responding. Check that it is running.',
      retryable: true,
    })
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const parsed = ProblemSchema.safeParse(body)
    throw new ApiProblem(
      parsed.success
        ? parsed.data
        : {
            type: 'about:blank#unknown',
            title: `Request failed (${response.status})`,
            status: response.status,
            retryable: response.status >= 500,
          },
    )
  }

  return schema.parse(await response.json())
}

export const ScoredSignalSchema = z.object({
  signal: SignalSchema,
  score: ScoreBreakdownSchema,
  rank: z.number(),
})
export type ScoredSignal = z.infer<typeof ScoredSignalSchema>

const QueueSchema = z.object({
  items: z.array(ScoredSignalSchema),
  nextCursor: z.string().nullable(),
})

const SignalsSchema = z.object({
  items: z.array(SignalSchema),
  nextCursor: z.string().nullable(),
})

const HealthSchema = z.object({
  status: z.string(),
  version: z.string(),
  checks: z.object({ database: z.string(), scoring: z.string() }),
})

const SectionSchema = z.object({
  id: z.string(),
  digestId: z.string(),
  key: z.string(),
  heading: z.string(),
  body: z.string(),
  order: z.number(),
  signalIds: z.array(z.string()),
  editedByHuman: z.boolean(),
})

const DigestSchema = z.object({
  id: z.string(),
  periodStart: z.string(),
  periodEnd: z.string(),
  promptVersion: z.string(),
  model: z.string(),
  status: z.string(),
  createdAt: z.string(),
  sections: z.array(SectionSchema),
})
export type Digest = z.infer<typeof DigestSchema>
export type DigestSection = z.infer<typeof SectionSchema>

const DigestListSchema = z.object({
  items: z.array(DigestSchema),
  nextCursor: z.string().nullable(),
})

const EvalRunSchema = z.object({
  id: z.string(),
  promptVersion: z.string(),
  model: z.string(),
  mode: z.string(),
  startedAt: z.string(),
  summary: z.unknown(),
  cases: z.array(
    z.object({
      scenarioId: z.string(),
      fkGrade: z.number(),
      jargonDensity: z.number(),
      faithfulnessDeterministic: z.number(),
      faithfulnessClaimLevel: z.number().nullable(),
      judgeTone: z.number().nullable(),
      judgeUsefulness: z.number().nullable(),
      passed: z.boolean(),
    }),
  ),
})
export type EvalRun = z.infer<typeof EvalRunSchema>

const EvalListSchema = z.object({
  items: z.array(EvalRunSchema),
  nextCursor: z.string().nullable(),
})

const DeadLetterSchema = z.object({
  id: z.string(),
  source: z.string(),
  stage: z.string(),
  error: z.string(),
  attempts: z.number(),
  lastAttemptAt: z.string(),
})

const DeadLetterListSchema = z.object({
  items: z.array(DeadLetterSchema),
  nextCursor: z.string().nullable(),
})

export const api = {
  health: () => request('/health', HealthSchema),
  queue: (params = '') => request(`/queue${params}`, QueueSchema),
  signals: (params = '') => request(`/signals${params}`, SignalsSchema),
  digests: () => request('/digests?limit=25', DigestListSchema),
  digest: (id: string) => request(`/digests/${id}`, DigestSchema),
  evals: () => request('/evals?limit=25', EvalListSchema),
  deadLetters: () => request('/admin/dead-letters', DeadLetterListSchema),

  async compare(a: string, b: string): Promise<unknown> {
    return request(
      `/queue/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
      z.object({ summary: z.string(), largestDifferentiator: z.string() }).loose(),
    )
  },

  async sync(source: string): Promise<void> {
    const response = await fetch(`${BASE}/sync/${source}`, { method: 'POST' })
    if (!response.ok) throw new Error(`Sync failed (${response.status})`)
  },

  async editSection(digestId: string, key: string, body: string): Promise<void> {
    const response = await fetch(`${BASE}/digests/${digestId}/sections/${key}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body }),
    })
    if (!response.ok) throw new Error(`Could not save the section (${response.status})`)
  },
}

export type { Signal, ScoreBreakdown }

/**
 * Consumes a server-sent event stream.
 *
 * The server guarantees exactly one terminal event, so a stream that ends
 * without `done` or `error` is a bug rather than a state to time out on. This
 * reports that explicitly instead of leaving a spinner running forever.
 */
export async function consumeSse(
  path: string,
  init: RequestInit,
  handlers: {
    onToken?: (text: string) => void
    onDone?: (data: unknown) => void
    onError?: (message: string, retryable: boolean) => void
  },
): Promise<void> {
  const response = await fetch(`${BASE}${path}`, init)

  if (!response.ok || response.body === null) {
    handlers.onError?.(`The request failed (${response.status})`, response.status >= 500)
    return
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let terminated = false

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += value

    const frames = buffer.split('\n\n')
    buffer = frames.pop() ?? ''

    for (const frame of frames) {
      const eventLine = frame.split('\n').find((l) => l.startsWith('event: '))
      const dataLine = frame.split('\n').find((l) => l.startsWith('data: '))
      if (eventLine === undefined || dataLine === undefined) continue

      const event = eventLine.slice(7).trim()
      const data: unknown = JSON.parse(dataLine.slice(6))

      if (event === 'token') {
        const parsed = z.object({ text: z.string() }).safeParse(data)
        if (parsed.success) handlers.onToken?.(parsed.data.text)
      } else if (event === 'done') {
        terminated = true
        handlers.onDone?.(data)
      } else if (event === 'error') {
        terminated = true
        const parsed = z.object({ message: z.string(), retryable: z.boolean() }).safeParse(data)
        handlers.onError?.(
          parsed.success ? parsed.data.message : 'The stream failed',
          parsed.success ? parsed.data.retryable : true,
        )
      }
    }
  }

  if (!terminated) {
    handlers.onError?.('The stream ended without finishing. Nothing was saved.', true)
  }
}
