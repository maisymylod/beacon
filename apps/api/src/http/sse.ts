import type { FastifyReply } from 'fastify'

/**
 * Server-sent events, with one guarantee that matters: every stream terminates
 * in exactly one of `done` or `error`.
 *
 * A client that never receives a terminal event has no way to distinguish "still
 * working" from "silently died", and the UI ends up guessing with a timeout. The
 * writer below enforces the guarantee rather than trusting each call site to
 * remember it.
 */

export type SseWriter = {
  send(event: string, data: unknown): void
  done(data: unknown): void
  fail(code: string, message: string, retryable: boolean): void
  readonly closed: boolean
}

export function openSse(reply: FastifyReply): SseWriter {
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    // Proxies that buffer will hold the whole stream and deliver it at the end,
    // which looks exactly like a hang to the client.
    'x-accel-buffering': 'no',
  })

  let terminated = false

  const write = (event: string, data: unknown): void => {
    if (terminated) return
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  return {
    get closed() {
      return terminated
    },
    send(event, data) {
      write(event, data)
    },
    done(data) {
      if (terminated) return
      write('done', data)
      terminated = true
      reply.raw.end()
    },
    fail(code, message, retryable) {
      if (terminated) return
      write('error', { code, message, retryable })
      terminated = true
      reply.raw.end()
    },
  }
}

/**
 * Runs a streaming handler and guarantees termination.
 *
 * If the handler throws after the headers are already sent, there is no way to
 * turn the response into a 500 any more. Without this the connection just closes
 * mid-stream and the client sees a truncated digest that looks complete.
 */
export async function streamGuarded(
  writer: SseWriter,
  handler: (writer: SseWriter) => Promise<void>,
): Promise<void> {
  try {
    await handler(writer)
    if (!writer.closed) {
      writer.fail('no_terminal_event', 'The handler finished without completing the stream', true)
    }
  } catch (error) {
    writer.fail(
      'generation_failed',
      error instanceof Error ? error.message : String(error),
      // A failure mid-generation is usually transient (upstream timeout, rate
      // limit). Offering a retry is the honest default here.
      true,
    )
  }
}
