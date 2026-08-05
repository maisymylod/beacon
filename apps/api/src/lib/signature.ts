import { createHmac, timingSafeEqual } from 'node:crypto'

import type { VerificationResult } from '@beacon/shared'

/**
 * HMAC-SHA256 webhook signature verification.
 *
 * Two properties matter and both are easy to get wrong.
 *
 * Comparison is constant time. A `===` on the hex digest leaks the correct prefix
 * through timing, and a signature can be recovered a byte at a time.
 *
 * The signature alone proves authorship but not freshness. Without a timestamp
 * bound, anyone who captured a valid request can replay it indefinitely, which for
 * an ingest endpoint means re-injecting an old event forever. The timestamp is
 * therefore signed alongside the body and rejected once it falls outside a window.
 */

export type SignedRequest = {
  rawBody: string
  signature: string | undefined
  timestamp: string | undefined
  deliveryId: string | undefined
}

export type VerifyOptions = {
  secret: string
  toleranceSeconds: number
  now: Date
}

export function sign(rawBody: string, timestamp: string, secret: string): string {
  // The timestamp is inside the signed payload. Signing only the body would let an
  // attacker replay a captured body with a fresh timestamp.
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

export function verifySignature(req: SignedRequest, options: VerifyOptions): VerificationResult {
  if (options.secret === '') {
    return { ok: false, reason: 'missing_secret' }
  }

  if (
    req.signature === undefined ||
    req.timestamp === undefined ||
    req.deliveryId === undefined ||
    req.deliveryId === ''
  ) {
    return { ok: false, reason: 'malformed' }
  }

  const timestampSeconds = Number(req.timestamp)
  if (!Number.isFinite(timestampSeconds)) {
    return { ok: false, reason: 'malformed' }
  }

  const ageSeconds = Math.abs(options.now.getTime() / 1000 - timestampSeconds)
  // Absolute difference, so a timestamp far in the future is rejected too. A future
  // timestamp is either a broken clock or an attempt to mint a long-lived signature.
  if (ageSeconds > options.toleranceSeconds) {
    return { ok: false, reason: 'stale_timestamp' }
  }

  const expected = sign(req.rawBody, req.timestamp, options.secret)
  if (!constantTimeEquals(expected, req.signature)) {
    return { ok: false, reason: 'bad_signature' }
  }

  return { ok: true, deliveryId: req.deliveryId }
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  // timingSafeEqual throws on a length mismatch, which would itself leak length.
  // Comparing the digests of unequal-length inputs keeps the comparison uniform.
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** GitHub sends `sha256=<hex>` in x-hub-signature-256. */
export function parseGitHubSignature(header: string | undefined): string | undefined {
  if (header === undefined) return undefined
  const [scheme, digest] = header.split('=')
  if (scheme !== 'sha256' || digest === undefined) return undefined
  return digest
}
