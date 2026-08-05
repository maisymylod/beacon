import { z } from 'zod'
import { DigestSectionKey, PromptVersion } from './enums.js'
import { Cuid } from './primitives.js'

/**
 * One SSE contract for all three streaming endpoints: digest generation, section
 * regeneration, and translate.
 *
 * Events are named rather than bare data frames, and the server guarantees that
 * every stream terminates in exactly one of `done` or `error`, including on
 * upstream timeout. A client that never receives a terminal event is a bug, not a
 * state the UI has to guess its way out of.
 */

export const SseStartSchema = z.object({
  id: Cuid,
  promptVersion: PromptVersion.optional(),
})

export const SseTokenSchema = z.object({
  sectionKey: DigestSectionKey.optional(),
  text: z.string(),
})

export const SseSectionSchema = z.object({
  sectionKey: DigestSectionKey,
  heading: z.string(),
  body: z.string(),
  signalIds: z.array(Cuid),
})

export const SseDoneSchema = z.object({
  id: Cuid,
  usage: z
    .object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
    })
    .nullable(),
})

export const SseErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
})

export const SseEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('start'), data: SseStartSchema }),
  z.object({ event: z.literal('token'), data: SseTokenSchema }),
  z.object({ event: z.literal('section'), data: SseSectionSchema }),
  z.object({ event: z.literal('done'), data: SseDoneSchema }),
  z.object({ event: z.literal('error'), data: SseErrorSchema }),
])
export type SseEvent = z.infer<typeof SseEventSchema>

export const SSE_TERMINAL_EVENTS = ['done', 'error'] as const
