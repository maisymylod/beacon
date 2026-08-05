import {
  Audience,
  CreateDigestInputSchema,
  DigestSectionKey,
  EditSectionInputSchema,
  PaginationInputSchema,
  SignalEstimateInputSchema,
  SignalFilterSchema,
  SignalSourceId,
  type Health,
  type ScoreBreakdown,
  type Signal,
} from '@beacon/shared'
import cors from '@fastify/cors'
import Fastify, { type FastifyInstance } from 'fastify'
import { z } from 'zod'

import type { Config } from '../config/env.js'
import type { Db } from '../db/client.js'
import { replayDeadLetter, runSync, ingestOne } from '../ingest/pipeline.js'
import type { Clock } from '../lib/clock.js'
import { systemClock } from '../lib/clock.js'
import { definedOnly } from '../lib/defined.js'
import { parseStringArrayColumn } from '../db/json.js'
import { createModelClient, type ModelClient } from '@beacon/prompts'
import { createChannel, type DigestChannel } from '../delivery/channel.js'
import { generateDigest, regenerateSection, translateSignal } from '../digest/service.js'
import { createScoringClient, toScoreRequestItem, type ScoringClient } from '../scoring/client.js'
import { openSse, streamGuarded } from './sse.js'
import type { SignalSource } from '../sources/types.js'
import {
  ApiError,
  badRequest,
  fromZod,
  notFound,
  sendProblem,
  unauthorized,
  upstreamUnavailable,
} from './problem.js'
import { toDeadLetter, toSignal, toSyncRun } from './serialize.js'

export type AppDeps = {
  db: Db
  config: Config
  sources: Map<string, SignalSource>
  clock?: Clock
  /** Injectable so tests can drive the engine without a running Python service. */
  scoring?: ScoringClient
  /** Injectable so tests never call a real model. */
  model?: ModelClient
  /** Injectable so tests never post to Slack. */
  channel?: DigestChannel
}

const VERSION = '0.1.0'

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const clock = deps.clock ?? systemClock
  const scoring = deps.scoring ?? createScoringClient(deps.config.SCORING_URL)

  // Built lazily: the whole stack must run with no key, and only the digest and
  // translate routes actually need one.
  const channel = deps.channel ?? createChannel(deps.config)

  const modelClient = (): ModelClient => {
    if (deps.model !== undefined) return deps.model
    if (deps.config.ANTHROPIC_API_KEY === '') {
      throw badRequest(
        'ANTHROPIC_API_KEY is not set, so digests cannot be generated. ' +
          'Everything else in Beacon runs without it.',
      )
    }
    return createModelClient(deps.config.ANTHROPIC_API_KEY, deps.config.ANTHROPIC_MODEL)
  }
  const app = Fastify({ logger: false })

  await app.register(cors, { origin: true })

  /**
   * The raw body is retained for every request, because signature verification
   * has to run over the exact bytes that were signed. Re-serialising the parsed
   * JSON produces different bytes for semantically identical input, so a receiver
   * that verifies against `JSON.stringify(body)` rejects valid requests from any
   * sender whose key order or spacing differs.
   */
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8')
    ;(req as { rawBody?: string }).rawBody = raw

    if (raw.length === 0) {
      done(null, {})
      return
    }
    try {
      done(null, JSON.parse(raw))
    } catch {
      done(badRequest('Body is not valid JSON'), undefined)
    }
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return sendProblem(reply, error.toProblem(request.url))
    }
    if (error instanceof z.ZodError) {
      return sendProblem(reply, fromZod(error))
    }
    // Anything unrecognised is a bug. It is reported as retryable because the
    // caller cannot tell a transient fault from a genuine defect, and a retry is
    // the cheaper wrong guess.
    request.log.error(error)
    return sendProblem(reply, {
      type: 'about:blank#internal',
      title: 'Internal error',
      status: 500,
      detail: error instanceof Error ? error.message : String(error),
      retryable: true,
      instance: request.url,
    })
  })

  app.setNotFoundHandler((request, reply) =>
    sendProblem(reply, {
      type: 'about:blank#not-found',
      title: 'Not found',
      status: 404,
      detail: `No route for ${request.method} ${request.url}`,
      retryable: false,
      instance: request.url,
    }),
  )

  app.get('/health', async (): Promise<Health> => {
    let database: 'ok' | 'failed' = 'ok'
    try {
      await deps.db.$queryRawUnsafe('SELECT 1')
    } catch {
      database = 'failed'
    }

    // Scoring is reported separately rather than folded into one status, because
    // "the API is up but cannot rank anything" is a materially different outage
    // from "the API is down".
    const scoringStatus = await probeScoring(deps.config.SCORING_URL)

    return {
      status: database === 'ok' && scoringStatus !== 'failed' ? 'ok' : 'degraded',
      version: VERSION,
      checks: { database, scoring: scoringStatus },
    }
  })

  app.get('/signals', async (request) => {
    const filter = SignalFilterSchema.parse(request.query)
    const { cursor, limit } = PaginationInputSchema.parse(request.query)

    const where = {
      ...(filter.state === undefined ? {} : { state: filter.state }),
      ...(filter.source === undefined ? {} : { source: filter.source }),
      ...(filter.kind === undefined ? {} : { kind: filter.kind }),
      // SQLite has no case-insensitive collation, so search goes through the
      // lowercase shadow column rather than a LIKE that would miss on case.
      ...(filter.q === undefined ? {} : { titleLower: { contains: filter.q.toLowerCase() } }),
    }

    const rows = await deps.db.signal.findMany({
      where,
      orderBy: [{ ingestedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
    })

    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows

    return {
      items: page.map(toSignal),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    }
  })

  app.get('/signals/:id', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params)
    const row = await deps.db.signal.findUnique({ where: { id } })
    if (row === null) throw notFound(`Signal ${id}`)
    return toSignal(row)
  })

  app.patch('/signals/:id/estimates', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params)
    const input = SignalEstimateInputSchema.parse(request.body)

    const signal = await deps.db.signal.findUnique({ where: { id } })
    if (signal === null) throw notFound(`Signal ${id}`)

    const fields = definedOnly(input)
    const row = await deps.db.signalEstimate.upsert({
      where: { signalId: id },
      create: { signalId: id, ...fields },
      update: fields,
    })

    return {
      signalId: row.signalId,
      businessValue: row.businessValue,
      timeCriticality: row.timeCriticality,
      riskReduction: row.riskReduction,
      effort: row.effort,
      note: row.note,
      updatedAt: row.updatedAt.toISOString(),
    }
  })

  app.post('/sync/:source', async (request) => {
    const { source: sourceId } = z.object({ source: SignalSourceId }).parse(request.params)
    const source = deps.sources.get(sourceId)
    if (source === undefined) throw notFound(`Source ${sourceId} is not enabled`)
    if (source.mode !== 'pull') {
      throw badRequest(`Source ${sourceId} is push based and cannot be polled`)
    }

    const result = await runSync(source, { db: deps.db, clock })
    return result
  })

  app.get('/sync/runs', async (request) => {
    const { limit } = PaginationInputSchema.parse(request.query)
    const rows = await deps.db.syncRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: limit,
    })
    return { items: rows.map(toSyncRun), nextCursor: null }
  })

  app.post('/webhooks/:source', async (request, reply) => {
    const { source: sourceId } = z.object({ source: SignalSourceId }).parse(request.params)
    const source = deps.sources.get(sourceId)
    if (source === undefined || source.mode !== 'push' || source.verify === undefined) {
      throw notFound(`Source ${sourceId} does not accept webhooks`)
    }

    const rawBody = (request as { rawBody?: string }).rawBody ?? ''
    const headers: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(request.headers)) {
      headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value
    }

    const verification = source.verify({ rawBody, headers }, { clock, log: () => undefined })

    if (!verification.ok) {
      // The reason is returned because the sender is a trusted integration that
      // needs to fix its own configuration, and the distinction between a bad
      // signature and a skewed clock is exactly what makes that possible.
      throw unauthorized(`Rejected: ${verification.reason}`)
    }

    // Delivery id first. An emitter that retries on timeout will resend a delivery
    // that in fact succeeded, and recording the id is what makes the second one a
    // no-op rather than a duplicate signal.
    const existing = await deps.db.webhookDelivery.findUnique({
      where: { deliveryId: verification.deliveryId },
    })
    if (existing !== null) {
      return reply.status(200).send({ status: 'duplicate', deliveryId: verification.deliveryId })
    }

    const outcome = await ingestOne(source, { payload: request.body }, { db: deps.db, clock })

    await deps.db.webhookDelivery.create({
      data: {
        deliveryId: verification.deliveryId,
        source: sourceId,
        signatureValid: true,
        outcome,
        receivedAt: clock.now(),
      },
    })

    return reply.status(outcome === 'ingested' ? 202 : 200).send({ status: outcome })
  })

  /**
   * The ranked queue.
   *
   * Scoring happens on read rather than on ingest, because the deadline term is a
   * function of the current time: a score computed at ingest is wrong by the next
   * morning. The trade is a call to the scoring service per request, bounded by the
   * page size.
   */
  app.get('/queue', async (request) => {
    const { limit } = PaginationInputSchema.parse(request.query)
    const filter = SignalFilterSchema.parse(request.query)

    const rows = await deps.db.signal.findMany({
      where: {
        // Closed items are excluded by default: a queue is what to work on next,
        // and finished work is not that. An explicit state filter overrides it.
        state: filter.state ?? 'open',
        ...(filter.source === undefined ? {} : { source: filter.source }),
        ...(filter.kind === undefined ? {} : { kind: filter.kind }),
      },
      include: { estimate: true },
      take: 500,
    })

    if (rows.length === 0) return { items: [], nextCursor: null }

    const response = await scoring.score(
      rows.map((row) => toScoreRequestItem(row, row.estimate)),
      clock.now(),
    )

    const byId = new Map(response.results.map((r) => [r.id, r.score]))
    const scored = rows
      .map((row) => ({ signal: toSignal(row), score: byId.get(row.id) }))
      .filter(
        (entry): entry is { signal: Signal; score: ScoreBreakdown } => entry.score !== undefined,
      )

    // Ties break on age then id, matching the engine, so the order is stable
    // across requests rather than reshuffling for items with equal scores.
    scored.sort((a, b) => {
      if (b.score.total !== a.score.total) return b.score.total - a.score.total
      const ageDelta = a.signal.sourceCreatedAt.localeCompare(b.signal.sourceCreatedAt)
      return ageDelta !== 0 ? ageDelta : a.signal.id.localeCompare(b.signal.id)
    })

    return {
      items: scored.slice(0, limit).map((entry, index) => ({ ...entry, rank: index + 1 })),
      nextCursor: null,
    }
  })

  /** Why one item outranks another, which is the question asked when someone disagrees. */
  app.get('/queue/compare', async (request) => {
    const { a, b } = z.object({ a: z.string(), b: z.string() }).parse(request.query)

    const [rowA, rowB] = await Promise.all([
      deps.db.signal.findUnique({ where: { id: a }, include: { estimate: true } }),
      deps.db.signal.findUnique({ where: { id: b }, include: { estimate: true } }),
    ])

    if (rowA === null) throw notFound(`Signal ${a}`)
    if (rowB === null) throw notFound(`Signal ${b}`)

    const comparison = await scoring.compare(
      toScoreRequestItem(rowA, rowA.estimate),
      toScoreRequestItem(rowB, rowB.estimate),
      clock.now(),
    )

    return { ...(comparison as object), signalA: toSignal(rowA), signalB: toSignal(rowB) }
  })

  // --- digests ---------------------------------------------------------------

  app.post('/digests', async (request, reply) => {
    const input = CreateDigestInputSchema.parse(request.body)
    const model = modelClient()

    const writer = openSse(reply)
    await streamGuarded(writer, async (sse) => {
      sse.send('start', { id: 'pending', promptVersion: input.promptVersion ?? 'v3' })

      const id = await generateDigest({
        db: deps.db,
        model,
        promptVersion: input.promptVersion ?? 'v3',
        modelName: deps.config.ANTHROPIC_MODEL,
        periodStart: new Date(input.periodStart),
        periodEnd: new Date(input.periodEnd),
        now: clock.now(),
        onToken: (text) => sse.send('token', { text }),
      })

      sse.done({ id, usage: null })
    })

    return reply
  })

  app.get('/digests', async (request) => {
    const { limit } = PaginationInputSchema.parse(request.query)
    const rows = await deps.db.digest.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { sections: { orderBy: { order: 'asc' } } },
    })
    return { items: rows.map(toDigest), nextCursor: null }
  })

  app.get('/digests/:id', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params)
    const row = await deps.db.digest.findUnique({
      where: { id },
      include: { sections: { orderBy: { order: 'asc' } } },
    })
    if (row === null) throw notFound(`Digest ${id}`)
    return toDigest(row)
  })

  app.patch('/digests/:id/sections/:key', async (request) => {
    const { id, key } = z.object({ id: z.string(), key: DigestSectionKey }).parse(request.params)
    const input = EditSectionInputSchema.parse(request.body)

    const existing = await deps.db.digestSection.findUnique({
      where: { digestId_key: { digestId: id, key } },
    })
    if (existing === null) throw notFound(`Section ${key} of digest ${id}`)

    const row = await deps.db.digestSection.update({
      where: { digestId_key: { digestId: id, key } },
      data: {
        ...(input.heading === undefined ? {} : { heading: input.heading }),
        body: input.body,
        // Marked so regenerating a neighbouring section does not silently
        // discard this edit without the composer being able to warn.
        editedByHuman: true,
      },
    })
    return toSection(row)
  })

  app.post('/digests/:id/sections/:key/regenerate', async (request, reply) => {
    const { id, key } = z.object({ id: z.string(), key: DigestSectionKey }).parse(request.params)
    const model = modelClient()

    const writer = openSse(reply)
    await streamGuarded(writer, async (sse) => {
      sse.send('start', { id })
      const body = await regenerateSection({
        db: deps.db,
        model,
        digestId: id,
        sectionKey: key,
        now: clock.now(),
        onToken: (text) => sse.send('token', { sectionKey: key, text }),
      })
      sse.send('section', { sectionKey: key, heading: key, body, signalIds: [] })
      sse.done({ id, usage: null })
    })

    return reply
  })

  app.post('/translate', async (request, reply) => {
    const { signalId, audience } = z
      .object({ signalId: z.string(), audience: Audience })
      .parse(request.body)

    const signal = await deps.db.signal.findUnique({ where: { id: signalId } })
    if (signal === null) throw notFound(`Signal ${signalId}`)
    const model = modelClient()

    const writer = openSse(reply)
    await streamGuarded(writer, async (sse) => {
      sse.send('start', { id: signalId })
      await translateSignal(model, signal, audience, (text) => sse.send('token', { text }))
      sse.done({ id: signalId, usage: null })
    })

    return reply
  })

  app.post('/digests/:id/send', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params)

    const digest = await deps.db.digest.findUnique({
      where: { id },
      include: { sections: { orderBy: { order: 'asc' } } },
    })
    if (digest === null) throw notFound(`Digest ${id}`)

    const delivery = await deps.db.delivery.create({
      data: { digestId: id, channel: channel.id, status: 'pending', attempts: 1 },
    })

    const result = await channel.send({
      id: digest.id,
      periodStart: digest.periodStart.toISOString(),
      periodEnd: digest.periodEnd.toISOString(),
      sections: digest.sections.map((s) => ({ key: s.key, heading: s.heading, body: s.body })),
    })

    await deps.db.delivery.update({
      where: { id: delivery.id },
      data: {
        status: result.ok ? 'sent' : 'failed',
        responseJson: JSON.stringify(result),
        sentAt: result.ok ? clock.now() : null,
      },
    })

    // A failed send is recorded and reported, never swallowed. The composer
    // shows the reason rather than a generic failure.
    if (!result.ok) {
      throw upstreamUnavailable(`Delivery to ${channel.id} failed: ${result.detail}`)
    }

    // Only mark the digest sent once a channel actually accepted it.
    await deps.db.digest.update({ where: { id }, data: { status: 'sent' } })

    return { id, channel: channel.id, detail: result.detail }
  })

  app.get('/evals', async (request) => {
    const { limit } = PaginationInputSchema.parse(request.query)
    const rows = await deps.db.evalRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: limit,
      include: { cases: true },
    })
    return {
      items: rows.map((run) => ({
        id: run.id,
        promptVersion: run.promptVersion,
        model: run.model,
        mode: run.mode,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        summary: JSON.parse(run.summaryJson) as unknown,
        cases: run.cases.map((c) => ({
          scenarioId: c.scenarioId,
          fkGrade: c.fkGrade,
          jargonDensity: c.jargonDensity,
          faithfulnessDeterministic: c.faithfulnessDeterministic,
          faithfulnessClaimLevel: c.faithfulnessClaimLevel,
          judgeTone: c.judgeTone,
          judgeUsefulness: c.judgeUsefulness,
          passed: c.passed,
        })),
      })),
      nextCursor: null,
    }
  })

  app.get('/admin/dead-letters', async (request) => {
    const { limit } = PaginationInputSchema.parse(request.query)
    const { unresolved } = z
      .object({ unresolved: z.coerce.boolean().default(true) })
      .parse(request.query)

    const rows = await deps.db.deadLetter.findMany({
      where: unresolved ? { resolvedAt: null } : {},
      orderBy: { lastAttemptAt: 'desc' },
      take: limit,
    })
    return { items: rows.map(toDeadLetter), nextCursor: null }
  })

  app.post('/admin/dead-letters/:id/replay', async (request) => {
    const { id } = z.object({ id: z.string() }).parse(request.params)

    const row = await deps.db.deadLetter.findUnique({ where: { id } })
    if (row === null) throw notFound(`Dead letter ${id}`)

    const source = deps.sources.get(row.source)
    if (source === undefined) throw badRequest(`Source ${row.source} is not enabled`)

    const outcome = await replayDeadLetter(id, source, { db: deps.db, clock })
    return { id, outcome }
  })

  return app
}

type SectionRow = {
  id: string
  digestId: string
  key: string
  heading: string
  body: string
  order: number
  signalIdsJson: string
  editedByHuman: boolean
}

function toSection(row: SectionRow) {
  return {
    id: row.id,
    digestId: row.digestId,
    key: row.key,
    heading: row.heading,
    body: row.body,
    order: row.order,
    signalIds: parseStringArrayColumn('signalIdsJson', row.signalIdsJson),
    editedByHuman: row.editedByHuman,
  }
}

function toDigest(row: {
  id: string
  periodStart: Date
  periodEnd: Date
  promptVersion: string
  model: string
  status: string
  createdAt: Date
  sections: SectionRow[]
}) {
  return {
    id: row.id,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    promptVersion: row.promptVersion,
    model: row.model,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    sections: row.sections.map(toSection),
  }
}

async function probeScoring(url: string): Promise<'ok' | 'failed' | 'skipped'> {
  try {
    const response = await fetch(new URL('/health', url), {
      signal: AbortSignal.timeout(2000),
    })
    return response.ok ? 'ok' : 'failed'
  } catch {
    // Not yet running is the normal state before phase 3 is deployed, and an
    // unreachable scoring service must not make the API look broken.
    return 'skipped'
  }
}
