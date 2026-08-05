import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import type { DeliveryChannel as ChannelId } from '@beacon/shared'
import { WebClient } from '@slack/web-api'

/**
 * Outbound delivery.
 *
 * One interface, so a second channel is a small file rather than a refactor.
 * Adding email or Teams means implementing `send` and adding one registry line;
 * nothing upstream knows or cares which channel is configured.
 */

export type RenderedDigest = {
  id: string
  periodStart: string
  periodEnd: string
  sections: { key: string; heading: string; body: string }[]
}

export type DeliveryResult = {
  ok: boolean
  detail: string
}

export type DigestChannel = {
  readonly id: ChannelId
  send(digest: RenderedDigest): Promise<DeliveryResult>
}

const SECTION_TITLES: Record<string, string> = {
  what_shipped: 'What shipped',
  what_broke: 'What broke',
  needs_decision: 'Needs a decision',
  at_risk: 'At risk',
}

/**
 * Block Kit rather than a wall of markdown.
 *
 * Sections with an empty body are dropped here rather than posted as a heading
 * with nothing under it. An empty section is the correct output when nothing
 * supports it, but in a Slack channel it reads as a bug.
 */
export function toBlocks(digest: RenderedDigest): unknown[] {
  // Formatted in UTC, not the server's local zone. Periods are stored and
  // reasoned about in UTC, and a server west of Greenwich would otherwise label
  // a period starting 27 July as "26 Jul" in the header a stakeholder reads.
  const format = (iso: string): string =>
    new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })

  const start = format(digest.periodStart)
  const end = format(digest.periodEnd)

  const blocks: unknown[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `Engineering digest, ${start} to ${end}` },
    },
  ]

  const populated = digest.sections.filter((section) => section.body.trim() !== '')

  if (populated.length === 0) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: '_Nothing significant to report for this period._',
      },
    })
    return blocks
  }

  for (const section of populated) {
    blocks.push({ type: 'divider' })
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${SECTION_TITLES[section.key] ?? section.heading}*\n${section.body}`,
      },
    })
  }

  return blocks
}

export function createSlackChannel(token: string, channelId: string): DigestChannel {
  const client = new WebClient(token)

  return {
    id: 'slack',
    async send(digest) {
      try {
        const response = await client.chat.postMessage({
          channel: channelId,
          blocks: toBlocks(digest) as never,
          // Fallback text for notifications and screen readers, which do not
          // render blocks.
          text: `Engineering digest for ${digest.periodStart} to ${digest.periodEnd}`,
        })
        return { ok: true, detail: `posted as ${String(response.ts)}` }
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

/**
 * The mock transport.
 *
 * Writes the rendered payload to disk and reports success, so the entire send
 * path including Block Kit rendering is exercised with no token. A mock that
 * only logged "would have sent" would leave the rendering untested until the
 * first real post.
 */
export function createMockChannel(outputDir = '.beacon-out'): DigestChannel {
  return {
    id: 'mock',
    send(digest) {
      const dir = resolve(process.cwd(), outputDir)
      mkdirSync(dir, { recursive: true })

      const path = resolve(dir, `digest-${digest.id}.json`)
      writeFileSync(
        path,
        `${JSON.stringify({ channel: 'mock', blocks: toBlocks(digest) }, null, 2)}\n`,
        'utf8',
      )

      return Promise.resolve({ ok: true, detail: `written to ${path}` })
    },
  }
}

export function createChannel(config: {
  SLACK_TRANSPORT: 'mock' | 'slack'
  SLACK_BOT_TOKEN: string
  SLACK_CHANNEL_ID: string
}): DigestChannel {
  // Credentials are already known to be present: the config layer refuses to
  // start with SLACK_TRANSPORT=slack and no token.
  return config.SLACK_TRANSPORT === 'slack'
    ? createSlackChannel(config.SLACK_BOT_TOKEN, config.SLACK_CHANNEL_ID)
    : createMockChannel()
}
