import {
  PaginationInputSchema,
  SignalEstimateInputSchema,
  SignalFilterSchema,
  SignalSourceId,
  type Health,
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
import type { SignalSource } from '../sources/types.js'
import { ApiError, badRequest, fromZod, notFound, sendProblem, unauthorized } from './problem.js'
import { toDeadLetter, toSignal, toSyncRun } from './serialize.js'

export type AppDeps = {
  db: Db
  config: Config
  sources: Map<string, SignalSource>
  clock?: Clock
}

const VERSION = '0.1.0'

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const clock = deps.clock ?? systemClock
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
    const scoring = await probeScoring(deps.config.SCORING_URL)

    return {
      status: database === 'ok' && scoring !== 'failed' ? 'ok' : 'degraded',
      version: VERSION,
      checks: { database, scoring },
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
