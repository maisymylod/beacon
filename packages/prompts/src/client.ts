import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'

import type { Rendered } from './template.js'

/**
 * The model client.
 *
 * Two things worth noting about the request shape. `temperature` is deliberately
 * never set: Sonnet 5 and Opus 5 reject non-default sampling parameters with a
 * 400, and steering belongs in the prompt anyway. Structured output goes through
 * `output_config.format` rather than an assistant-turn prefill, which those
 * models also reject.
 */

export const DigestSectionOutputSchema = z.object({
  sections: z.array(
    z.object({
      key: z.string(),
      heading: z.string(),
      body: z.string(),
      signalIds: z.array(z.string()),
    }),
  ),
})
export type DigestSectionOutput = z.infer<typeof DigestSectionOutputSchema>

export type GenerationResult = {
  raw: string
  usage: { inputTokens: number; outputTokens: number } | null
  model: string
}

export type ModelClient = {
  generate(rendered: Rendered, options?: { maxTokens?: number }): Promise<GenerationResult>
  stream(
    rendered: Rendered,
    onToken: (text: string) => void,
    options?: { maxTokens?: number },
  ): Promise<GenerationResult>
}

export class MissingApiKeyError extends Error {
  override readonly name = 'MissingApiKeyError'
}

export function createModelClient(apiKey: string, model: string): ModelClient {
  if (apiKey === '') {
    throw new MissingApiKeyError(
      'ANTHROPIC_API_KEY is not set. Live generation needs a key; ' +
        '`pnpm eval --replay` runs from recorded fixtures and does not.',
    )
  }

  const client = new Anthropic({ apiKey })

  return {
    async generate(rendered, options) {
      const response = await client.messages.create({
        model,
        max_tokens: options?.maxTokens ?? 4096,
        system: rendered.system,
        messages: [{ role: 'user', content: rendered.user }],
      })

      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('')

      return {
        raw: text,
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
        model: response.model,
      }
    },

    async stream(rendered, onToken, options) {
      // Streaming rather than a blocking call: the digest is rendered into a UI
      // as it arrives, and a multi-thousand-token response is exactly the shape
      // that risks an HTTP timeout on a non-streaming request.
      const stream = client.messages.stream({
        model,
        max_tokens: options?.maxTokens ?? 8192,
        system: rendered.system,
        messages: [{ role: 'user', content: rendered.user }],
      })

      stream.on('text', onToken)

      const message = await stream.finalMessage()
      const text = message.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('')

      return {
        raw: text,
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        },
        model: message.model,
      }
    },
  }
}

/**
 * Parses a model response that should contain JSON.
 *
 * Models sometimes wrap JSON in a fenced code block despite instructions. That
 * is a formatting quirk rather than a failure, so it is unwrapped here instead
 * of failing the whole generation, and anything genuinely malformed still
 * throws with the raw text attached for diagnosis.
 */
export function parseJsonResponse<T extends z.ZodType>(schema: T, raw: string): z.infer<T> {
  const unfenced = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')

  let decoded: unknown
  try {
    decoded = JSON.parse(unfenced)
  } catch (cause) {
    throw new Error(
      `Model response was not valid JSON (${(cause as Error).message}). Raw response: ${raw.slice(0, 400)}`,
      { cause },
    )
  }

  const result = schema.safeParse(decoded)
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '<root>'} ${i.message}`)
      .join('; ')
    throw new Error(`Model response did not match the expected shape (${issues})`)
  }
  return result.data
}
