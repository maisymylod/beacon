import { describe, expect, it } from 'vitest'

import { parseGitHubSignature, sign, verifySignature } from './signature.js'

const secret = 'shared-secret'
const now = new Date('2026-08-05T12:00:00.000Z')
const timestamp = String(Math.floor(now.getTime() / 1000))
const rawBody = '{"id":"evt-1","title":"Checkout failing"}'

const options = { secret, toleranceSeconds: 300, now }

function signed(overrides: Partial<Parameters<typeof verifySignature>[0]> = {}) {
  return {
    rawBody,
    timestamp,
    signature: sign(rawBody, timestamp, secret),
    deliveryId: 'delivery-1',
    ...overrides,
  }
}

describe('verifySignature', () => {
  it('accepts a correctly signed request', () => {
    expect(verifySignature(signed(), options)).toEqual({ ok: true, deliveryId: 'delivery-1' })
  })

  it('rejects a body that changed after signing', () => {
    const result = verifySignature(signed({ rawBody: `${rawBody} ` }), options)
    expect(result).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects a signature made with a different secret', () => {
    const result = verifySignature(
      signed({ signature: sign(rawBody, timestamp, 'wrong-secret') }),
      options,
    )
    expect(result).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects an unsigned request', () => {
    expect(verifySignature(signed({ signature: undefined }), options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('refuses to verify anything when no secret is configured', () => {
    // Otherwise an unset secret would silently make every request valid, which is
    // strictly worse than having no endpoint at all.
    expect(verifySignature(signed(), { ...options, secret: '' })).toEqual({
      ok: false,
      reason: 'missing_secret',
    })
  })

  it('requires a delivery id, since idempotency depends on it', () => {
    expect(verifySignature(signed({ deliveryId: undefined }), options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifySignature(signed({ deliveryId: '' }), options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  describe('replay protection', () => {
    it('accepts a request at the edge of the tolerance window', () => {
      const old = String(Math.floor(now.getTime() / 1000) - 300)
      const result = verifySignature(
        { rawBody, timestamp: old, signature: sign(rawBody, old, secret), deliveryId: 'd' },
        options,
      )
      expect(result.ok).toBe(true)
    })

    // Without this, anyone who captured one valid request could replay it forever.
    it('rejects a correctly signed request that is too old', () => {
      const old = String(Math.floor(now.getTime() / 1000) - 301)
      const result = verifySignature(
        { rawBody, timestamp: old, signature: sign(rawBody, old, secret), deliveryId: 'd' },
        options,
      )
      expect(result).toEqual({ ok: false, reason: 'stale_timestamp' })
    })

    it('rejects a timestamp far in the future', () => {
      const future = String(Math.floor(now.getTime() / 1000) + 3600)
      const result = verifySignature(
        { rawBody, timestamp: future, signature: sign(rawBody, future, secret), deliveryId: 'd' },
        options,
      )
      expect(result).toEqual({ ok: false, reason: 'stale_timestamp' })
    })

    it('rejects a non-numeric timestamp', () => {
      expect(verifySignature(signed({ timestamp: 'yesterday' }), options).ok).toBe(false)
    })

    // The timestamp is inside the signed payload. If it were not, an attacker could
    // pair a captured body with a fresh timestamp and pass both checks.
    it('rejects a fresh timestamp swapped onto an old signature', () => {
      const fresh = String(Math.floor(now.getTime() / 1000))
      const oldTimestamp = String(Math.floor(now.getTime() / 1000) - 1000)
      const result = verifySignature(
        {
          rawBody,
          timestamp: fresh,
          signature: sign(rawBody, oldTimestamp, secret),
          deliveryId: 'd',
        },
        options,
      )
      expect(result).toEqual({ ok: false, reason: 'bad_signature' })
    })
  })

  it('does not throw on a signature of a different length', () => {
    // timingSafeEqual throws on length mismatch, which would turn a malformed
    // request into a 500 and leak length through the error.
    expect(() => verifySignature(signed({ signature: 'abc' }), options)).not.toThrow()
    expect(verifySignature(signed({ signature: 'abc' }), options).ok).toBe(false)
  })
})

describe('parseGitHubSignature', () => {
  it('extracts the digest from the sha256 prefixed header', () => {
    expect(parseGitHubSignature('sha256=abc123')).toBe('abc123')
  })

  it('rejects an unexpected algorithm rather than trusting it', () => {
    expect(parseGitHubSignature('sha1=abc123')).toBeUndefined()
    expect(parseGitHubSignature(undefined)).toBeUndefined()
  })
})
