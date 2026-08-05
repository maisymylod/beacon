import {
  DigestSectionKey,
  type Audience,
  type DigestSectionKey as SectionKey,
  type PromptVersion,
} from '@beacon/shared'
import {
  DigestSectionOutputSchema,
  digestTemplates,
  parseJsonResponse,
  selectVersion,
  translateV1,
  type DigestSignal,
  type ModelClient,
} from '@beacon/prompts'

import type { Db } from '../db/client.js'
import { serializeJsonColumn } from '../db/json.js'
import type { Signal } from '../generated/prisma/client.js'
import { parseStringArrayColumn } from '../db/json.js'

/**
 * Digest generation.
 *
 * The prompt is selected by version and recorded on the digest row, so any
 * stored digest can be traced to the exact template that produced it. Sections
 * are written as rows rather than one blob, which is what makes regenerating a
 * single section a real operation and lets a human edit survive regeneration of
 * its neighbours.
 */

const MS_PER_DAY = 86_400_000

export function toDigestSignal(signal: Signal, now: Date): DigestSignal {
  const daysOverdue =
    signal.dueAt === null || signal.dueAt.getTime() >= now.getTime()
      ? null
      : Math.floor((now.getTime() - signal.dueAt.getTime()) / MS_PER_DAY)

  return {
    id: signal.id,
    kind: signal.kind,
    title: signal.title,
    project: signal.project,
    severity: signal.severity,
    state: signal.state,
    labels: parseStringArrayColumn('labelsJson', signal.labelsJson),
    dueAt: signal.dueAt?.toISOString() ?? null,
    daysOverdue,
    score: 0,
  }
}

export type GenerateOptions = {
  db: Db
  model: ModelClient
  promptVersion: PromptVersion
  modelName: string
  periodStart: Date
  periodEnd: Date
  now: Date
  onToken?: (text: string) => void
}

export async function generateDigest(options: GenerateOptions): Promise<string> {
  const signals = await options.db.signal.findMany({
    where: {
      sourceUpdatedAt: { gte: options.periodStart, lte: options.periodEnd },
    },
    take: 200,
  })

  const template = selectVersion(digestTemplates, options.promptVersion)
  const rendered = template.render({
    periodStart: options.periodStart.toISOString(),
    periodEnd: options.periodEnd.toISOString(),
    signals: signals.map((signal) => toDigestSignal(signal, options.now)),
  })

  const result =
    options.onToken === undefined
      ? await options.model.generate(rendered)
      : await options.model.stream(rendered, options.onToken)

  const parsed = parseJsonResponse(DigestSectionOutputSchema, result.raw)

  const digest = await options.db.digest.create({
    data: {
      periodStart: options.periodStart,
      periodEnd: options.periodEnd,
      promptVersion: options.promptVersion,
      model: options.modelName,
      status: 'draft',
      createdAt: options.now,
    },
  })

  // Sections are written in the canonical order rather than whatever order the
  // model returned, so the composer and the digest always read the same way.
  const order = new Map(DigestSectionKey.options.map((key, index) => [key, index]))

  for (const section of parsed.sections) {
    const key = DigestSectionKey.safeParse(section.key)
    if (!key.success) continue

    await options.db.digestSection.create({
      data: {
        digestId: digest.id,
        key: key.data,
        heading: section.heading,
        body: section.body,
        order: order.get(key.data) ?? 99,
        signalIdsJson: serializeJsonColumn(section.signalIds),
        editedByHuman: false,
      },
    })
  }

  return digest.id
}

export type RegenerateOptions = {
  db: Db
  model: ModelClient
  digestId: string
  sectionKey: SectionKey
  now: Date
  onToken?: (text: string) => void
}

/**
 * Regenerates one section.
 *
 * The whole digest is regenerated and only the requested section is written
 * back. Generating a section in isolation would lose the cross-section context
 * that stops the same item appearing under two headings.
 */
export async function regenerateSection(options: RegenerateOptions): Promise<string> {
  const digest = await options.db.digest.findUniqueOrThrow({
    where: { id: options.digestId },
    include: { sections: true },
  })

  const signals = await options.db.signal.findMany({
    where: { sourceUpdatedAt: { gte: digest.periodStart, lte: digest.periodEnd } },
    take: 200,
  })

  const template = selectVersion(digestTemplates, digest.promptVersion as PromptVersion)
  const rendered = template.render({
    periodStart: digest.periodStart.toISOString(),
    periodEnd: digest.periodEnd.toISOString(),
    signals: signals.map((signal) => toDigestSignal(signal, options.now)),
  })

  const result =
    options.onToken === undefined
      ? await options.model.generate(rendered)
      : await options.model.stream(rendered, options.onToken)

  const parsed = parseJsonResponse(DigestSectionOutputSchema, result.raw)
  const replacement = parsed.sections.find((s) => s.key === options.sectionKey)

  if (replacement === undefined) {
    throw new Error(`The model did not return a "${options.sectionKey}" section`)
  }

  await options.db.digestSection.update({
    where: { digestId_key: { digestId: digest.id, key: options.sectionKey } },
    data: {
      heading: replacement.heading,
      body: replacement.body,
      signalIdsJson: serializeJsonColumn(replacement.signalIds),
      // Regenerating clears the human-edited flag: the human's text is gone, so
      // claiming it is still edited by hand would be a lie to the composer.
      editedByHuman: false,
    },
  })

  return replacement.body
}

export async function translateSignal(
  model: ModelClient,
  signal: Signal,
  audience: Audience,
  onToken: (text: string) => void,
): Promise<string> {
  const rendered = translateV1.render({
    audience,
    signal: {
      title: signal.title,
      body: signal.body,
      kind: signal.kind,
      project: signal.project,
      severity: signal.severity,
      state: signal.state,
      labels: parseStringArrayColumn('labelsJson', signal.labelsJson),
      dueAt: signal.dueAt?.toISOString() ?? null,
    },
  })

  const result = await model.stream(rendered, onToken, { maxTokens: 2048 })
  return result.raw
}
