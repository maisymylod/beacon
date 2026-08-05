import type { NormalizedSignal, VerificationResult } from '@beacon/shared'
import { Severity } from '@beacon/shared'
import { z } from 'zod'

import { verifySignature } from '../lib/signature.js'
import type { IncomingRequest, RawSignal, SignalSource, SyncContext } from './types.js'
import { NormalizeError } from './types.js'

/**
 * The generic webhook receiver, for error events from any emitter.
 *
 * Push rather than pull, so there is no cursor and no pagination. What it has
 * instead is the two things a receiving endpoint must get right: it proves the
 * sender holds the shared secret, and it proves the request is not a replay of one
 * captured earlier.
 *
 * The event id supplied by the sender becomes the idempotency key. Emitters retry
 * on timeout, and an at-least-once sender pointed at a non-idempotent receiver
 * produces duplicate signals for a single incident, which is exactly the noise
 * Beacon exists to reduce.
 */

export const ErrorEventSchema = z.object({
  /** Stable across redeliveries of the same event. */
  id: z.string().min(1),
  title: z.string().min(1),
  message: z.string().nullable().optional(),
  service: z.string().min(1),
  severity: Severity.nullable().optional(),
  url: z.url().nullable().optional(),
  occurredAt: z.iso.datetime(),
  dueAt: z.iso.datetime().nullable().optional(),
  labels: z.array(z.string()).default([]),
})
export type ErrorEvent = z.infer<typeof ErrorEventSchema>

export type WebhookSourceOptions = {
  secret: string
  toleranceSeconds: number
}

export function webhookIdempotencyKey(eventId: string): string {
  return `webhook:${eventId}`
}

export function createWebhookSource(options: WebhookSourceOptions): SignalSource {
  return {
    id: 'webhook',
    mode: 'push',

    verify(req: IncomingRequest, ctx: SyncContext): VerificationResult {
      return verifySignature(
        {
          rawBody: req.rawBody,
          signature: req.headers['x-beacon-signature'],
          timestamp: req.headers['x-beacon-timestamp'],
          deliveryId: req.headers['x-beacon-delivery'],
        },
        {
          secret: options.secret,
          toleranceSeconds: options.toleranceSeconds,
          now: ctx.clock.now(),
        },
      )
    },

    idempotencyKey(raw: RawSignal): string {
      const event = parseEvent(raw)
      return webhookIdempotencyKey(event.id)
    },

    normalize(raw: RawSignal): NormalizedSignal {
      const event = parseEvent(raw)
      const occurredAt = new Date(event.occurredAt).toISOString()

      return {
        source: 'webhook',
        sourceId: event.id,
        idempotencyKey: webhookIdempotencyKey(event.id),
        kind: 'error_event',
        title: event.title,
        body: event.message ?? null,
        url: event.url ?? null,
        state: 'open',
        author: 'monitoring',
        project: event.service,
        labels: event.labels,
        severity: event.severity ?? null,
        diffSize: null,
        dueAt: event.dueAt ?? null,
        sourceCreatedAt: occurredAt,
        sourceUpdatedAt: occurredAt,
      }
    },
  }
}

function parseEvent(raw: RawSignal): ErrorEvent {
  const result = ErrorEventSchema.safeParse(raw.payload)
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '<root>'} ${i.message}`)
      .join('; ')
    throw new NormalizeError(`Invalid error event payload: ${issues}`)
  }
  return result.data
}
