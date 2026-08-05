import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

/**
 * Client for the deterministic metrics, which live in the Python service.
 *
 * The harness does not reimplement them. There is exactly one Flesch-Kincaid
 * implementation in this repository and it is the one with the tests.
 */

const ReadabilitySchema = z.object({
  fkGrade: z.number(),
  sentenceCount: z.number(),
  wordCount: z.number(),
  syllableCount: z.number(),
  maskedTokens: z.array(z.string()),
})

const JargonSchema = z.object({
  density: z.number(),
  totalTokens: z.number(),
  hits: z.array(z.object({ term: z.string(), count: z.number() })),
})

const FaithfulnessSchema = z.object({
  score: z.number(),
  checkedTokens: z.number(),
  ungroundedTokens: z.array(z.string()),
})

export type Readability = z.infer<typeof ReadabilitySchema>
export type Jargon = z.infer<typeof JargonSchema>
export type DeterministicFaithfulness = z.infer<typeof FaithfulnessSchema>

export type MetricsClient = {
  readability(text: string): Promise<Readability>
  jargon(text: string): Promise<Jargon>
  faithfulness(text: string, signals: unknown[]): Promise<DeterministicFaithfulness>
}

export function loadJargonTerms(): string[] {
  const here = dirname(fileURLToPath(import.meta.url))
  // src/eval at dev time, dist/eval after a build. The data directory sits at
  // the package root either way.
  const path = resolve(here, '..', '..', 'data', 'jargon.txt')

  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
}

export function createMetricsClient(baseUrl: string): MetricsClient {
  const terms = loadJargonTerms()

  async function post<T extends z.ZodType>(
    path: string,
    body: unknown,
    schema: T,
  ): Promise<z.infer<T>> {
    let response: Response
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (cause) {
      throw new Error(
        `The scoring service at ${baseUrl} is unreachable, so metrics cannot be computed. ` +
          `Start it with "make scoring" or "docker compose up". (${(cause as Error).message})`,
        { cause },
      )
    }

    if (!response.ok) {
      throw new Error(`Scoring service returned ${response.status} for ${path}`)
    }
    return schema.parse(await response.json())
  }

  return {
    readability: (text) => post('/metrics/readability', { text }, ReadabilitySchema),
    jargon: (text) => post('/metrics/jargon', { text, terms }, JargonSchema),
    faithfulness: (text, signals) =>
      post('/metrics/faithfulness', { text, signals }, FaithfulnessSchema),
  }
}
