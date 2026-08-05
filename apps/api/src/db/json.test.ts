import { z } from 'zod'
import { describe, expect, it } from 'vitest'

import {
  JsonColumnError,
  parseJsonColumn,
  parseStringArrayColumn,
  serializeJsonColumn,
} from './json.js'

describe('parseStringArrayColumn', () => {
  it('round trips a list', () => {
    const labels = ['security', 'customer-impact']
    expect(parseStringArrayColumn('labelsJson', serializeJsonColumn(labels))).toEqual(labels)
  })

  it('handles the empty default', () => {
    expect(parseStringArrayColumn('labelsJson', '[]')).toEqual([])
  })

  it('fails loudly on malformed JSON, naming the column', () => {
    expect(() => parseStringArrayColumn('labelsJson', '[oops')).toThrow(JsonColumnError)
    expect(() => parseStringArrayColumn('labelsJson', '[oops')).toThrow(/labelsJson/)
  })

  // The reason this helper exists: a bare JSON.parse would hand back `any` here and
  // the wrong type would spread silently instead of stopping at the read.
  it('rejects valid JSON of the wrong shape', () => {
    expect(() => parseStringArrayColumn('labelsJson', '{"a":1}')).toThrow(JsonColumnError)
    expect(() => parseStringArrayColumn('labelsJson', '[1,2,3]')).toThrow(JsonColumnError)
    expect(() => parseStringArrayColumn('labelsJson', 'null')).toThrow(JsonColumnError)
  })
})

describe('parseJsonColumn', () => {
  const Breakdown = z.object({ total: z.number(), reasons: z.array(z.string()) })

  it('returns a typed value', () => {
    const parsed = parseJsonColumn(
      'breakdownJson',
      Breakdown,
      '{"total":17.2,"reasons":["due soon"]}',
    )
    expect(parsed.total).toBeCloseTo(17.2)
    expect(parsed.reasons).toEqual(['due soon'])
  })

  it('includes the failing path in the message, so a corrupt row is diagnosable', () => {
    expect(() =>
      parseJsonColumn('breakdownJson', Breakdown, '{"total":"nope","reasons":[]}'),
    ).toThrow(/breakdownJson.*total/s)
  })
})
