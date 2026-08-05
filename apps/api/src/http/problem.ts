import type { Problem } from '@beacon/shared'
import type { FastifyReply } from 'fastify'
import { type z } from 'zod'

/**
 * RFC 7807 problem details, as the single error shape for the whole API.
 *
 * `retryable` is the field that earns its place. The frontend has to decide whether
 * offering a retry button is honest, and without an explicit flag it would have to
 * infer that from the status code, which is wrong often enough to matter: a 503 is
 * worth retrying, a 422 never is, and a 500 depends entirely on what threw.
 */

export class ApiError extends Error {
  override readonly name = 'ApiError'

  constructor(
    readonly status: number,
    readonly type: string,
    readonly title: string,
    readonly options: { detail?: string; retryable?: boolean } = {},
  ) {
    super(options.detail ?? title)
  }

  toProblem(instance: string): Problem {
    const problem: Problem = {
      type: this.type,
      title: this.title,
      status: this.status,
      retryable: this.options.retryable ?? false,
      instance,
    }
    if (this.options.detail !== undefined) problem.detail = this.options.detail
    return problem
  }
}

export const notFound = (what: string): ApiError =>
  new ApiError(404, 'about:blank#not-found', 'Not found', {
    detail: `${what} does not exist`,
    retryable: false,
  })

export const badRequest = (detail: string): ApiError =>
  new ApiError(400, 'about:blank#bad-request', 'Bad request', { detail, retryable: false })

export const unprocessable = (detail: string): ApiError =>
  new ApiError(422, 'about:blank#unprocessable', 'Unprocessable', { detail, retryable: false })

export const unauthorized = (detail: string): ApiError =>
  new ApiError(401, 'about:blank#unauthorized', 'Unauthorized', { detail, retryable: false })

export const upstreamUnavailable = (detail: string): ApiError =>
  new ApiError(503, 'about:blank#upstream-unavailable', 'Upstream unavailable', {
    detail,
    retryable: true,
  })

/** Turns a zod failure into a problem that names every offending field at once. */
export function fromZod(error: z.ZodError): Problem {
  return {
    type: 'about:blank#validation',
    title: 'Validation failed',
    status: 422,
    retryable: false,
    errors: error.issues.map((issue) => ({
      path: issue.path.join('.') || '<root>',
      message: issue.message,
    })),
  }
}

export function sendProblem(reply: FastifyReply, problem: Problem): FastifyReply {
  return reply.status(problem.status).type('application/problem+json').send(problem)
}
