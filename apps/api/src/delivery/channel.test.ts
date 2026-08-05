import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createMockChannel, toBlocks, type RenderedDigest } from './channel.js'

const digest: RenderedDigest = {
  id: 'dig_1',
  periodStart: '2026-07-27T00:00:00.000Z',
  periodEnd: '2026-08-03T00:00:00.000Z',
  sections: [
    { key: 'what_shipped', heading: 'What shipped', body: 'Two small fixes went out.' },
    { key: 'what_broke', heading: 'What broke', body: 'Invoice emails stopped sending.' },
    { key: 'needs_decision', heading: 'Needs a decision', body: '' },
    { key: 'at_risk', heading: 'At risk', body: '   ' },
  ],
}

const outDir = join(tmpdir(), `beacon-delivery-${process.pid}`)

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true })
})

describe('toBlocks', () => {
  // Formatted in UTC. A server west of Greenwich would otherwise render a period
  // starting 2026-07-27T00:00:00Z as "26 Jul" in the header a stakeholder reads.
  it('opens with a header naming the period in UTC, not the server timezone', () => {
    const blocks = toBlocks(digest) as { type: string; text?: { text?: string } }[]
    expect(blocks[0]?.type).toBe('header')
    expect(blocks[0]?.text?.text).toContain('27 Jul')
    expect(blocks[0]?.text?.text).toContain('3 Aug')
  })

  // An empty section is correct output when nothing supports it, but posted to a
  // channel as a bare heading it reads as a bug.
  it('drops sections with no content instead of posting empty headings', () => {
    const text = JSON.stringify(toBlocks(digest))
    expect(text).toContain('What shipped')
    expect(text).toContain('What broke')
    expect(text).not.toContain('Needs a decision')
    expect(text).not.toContain('At risk')
  })

  it('treats whitespace as empty', () => {
    expect(JSON.stringify(toBlocks(digest))).not.toContain('At risk')
  })

  it('says so plainly when a whole digest is empty', () => {
    const empty: RenderedDigest = {
      ...digest,
      sections: digest.sections.map((s) => ({ ...s, body: '' })),
    }
    const text = JSON.stringify(toBlocks(empty))
    expect(text).toContain('Nothing significant to report')
  })

  it('uses the canonical section titles rather than whatever the model wrote', () => {
    const odd: RenderedDigest = {
      ...digest,
      sections: [{ key: 'what_broke', heading: 'Stuff That Went Wrong!!', body: 'Something.' }],
    }
    const text = JSON.stringify(toBlocks(odd))
    expect(text).toContain('What broke')
    expect(text).not.toContain('Stuff That Went Wrong')
  })
})

describe('mock channel', () => {
  // A mock that only logged "would have sent" would leave Block Kit rendering
  // untested until the first real post.
  it('exercises the whole send path and writes the rendered payload', async () => {
    const channel = createMockChannel(outDir)
    const result = await channel.send(digest)

    expect(result.ok).toBe(true)
    expect(channel.id).toBe('mock')

    const written: unknown = JSON.parse(
      readFileSync(join(outDir, `digest-${digest.id}.json`), 'utf8'),
    )
    const parsed = written as { channel: string; blocks: unknown[] }

    expect(parsed.channel).toBe('mock')
    expect(parsed.blocks.length).toBeGreaterThan(1)
    expect(JSON.stringify(parsed.blocks)).toContain('Invoice emails')
  })

  it('reports where it wrote to, so the path is discoverable', async () => {
    const result = await createMockChannel(outDir).send(digest)
    expect(result.detail).toContain(outDir)
  })
})
