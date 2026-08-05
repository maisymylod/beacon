import {
  ScoreComparisonSchema,
  ScoreResponseSchema,
  type ScoreRequestItem,
  type ScoreResponse,
} from '@beacon/shared'

import { upstreamUnavailable } from '../http/problem.js'
import type { Signal } from '../generated/prisma/client.js'
import type { SignalEstimate } from '../generated/prisma/client.js'
import { parseStringArrayColumn } from '../db/json.js'

/**
 * Client for the Python scoring service.
 *
 * The response is parsed against the shared contract rather than trusted. The
 * service is a separate deployable that can be rolled independently, so "the other
 * side is a version behind" is a normal state rather than an exotic one, and it
 * should surface as a clear upstream error instead of an undefined field rendering
 * as NaN in the triage board.
 */

export type ScoringClient = {
  score(items: ScoreRequestItem[], now?: Date): Promise<ScoreResponse>
  compare(a: ScoreRequestItem, b: ScoreRequestItem, now?: Date): Promise<unknown>
}

export function createScoringClient(baseUrl: string, timeoutMs = 5000): ScoringClient {
  async function post(path: string, body: unknown): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (cause) {
      throw upstreamUnavailable(
        `The scoring service at ${baseUrl} is unreachable (${describe(cause)})`,
      )
    }

    if (!response.ok) {
      throw upstreamUnavailable(`The scoring service returned ${response.status}`)
    }

    return response.json()
  }

  return {
    async score(items, now) {
      const payload = await post('/score', {
        items,
        ...(now === undefined ? {} : { now: now.toISOString() }),
      })
      return ScoreResponseSchema.parse(payload)
    },

    async compare(a, b, now) {
      return post('/compare', { a, b, ...(now === undefined ? {} : { now: now.toISOString() }) })
    },
  }
}

/** Projects a stored signal onto the narrow shape the engine needs. */
export function toScoreRequestItem(
  signal: Signal,
  estimate: SignalEstimate | null,
): ScoreRequestItem {
  const override =
    estimate === null
      ? null
      : {
          ...(estimate.businessValue === null ? {} : { businessValue: estimate.businessValue }),
          ...(estimate.timeCriticality === null
            ? {}
            : { timeCriticality: estimate.timeCriticality }),
          ...(estimate.riskReduction === null ? {} : { riskReduction: estimate.riskReduction }),
          ...(estimate.effort === null ? {} : { effort: estimate.effort }),
        }

  return {
    id: signal.id,
    kind: signal.kind as ScoreRequestItem['kind'],
    state: signal.state as ScoreRequestItem['state'],
    labels: parseStringArrayColumn('labelsJson', signal.labelsJson),
    severity: signal.severity as ScoreRequestItem['severity'],
    dueAt: signal.dueAt?.toISOString() ?? null,
    sourceCreatedAt: signal.sourceCreatedAt.toISOString(),
    sourceUpdatedAt: signal.sourceUpdatedAt.toISOString(),
    diffSize: signal.diffSize,
    override,
  }
}

export { ScoreComparisonSchema }

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}
