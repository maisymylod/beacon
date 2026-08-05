import type { SignalSourceId } from '@beacon/shared'

import type { Config } from '../config/env.js'
import { createGitHubSource } from './github.js'
import { createMockSource } from './mock.js'
import type { SignalSource } from './types.js'
import { createWebhookSource } from './webhook.js'

/**
 * Builds the sources named in SIGNAL_SOURCES.
 *
 * Adding a fourth source is an implementation of SignalSource plus one case here.
 * Nothing downstream changes: ingest, idempotency, dead-lettering, and scoring are
 * identical whatever produced the signal.
 *
 * Credentials are already known to be present, because the config layer refuses to
 * start when a source is enabled without them. This function therefore does no
 * defensive checking of its own, and there is exactly one place that rule lives.
 */
export function buildSources(config: Config): Map<SignalSourceId, SignalSource> {
  const sources = new Map<SignalSourceId, SignalSource>()

  for (const id of config.SIGNAL_SOURCES) {
    switch (id) {
      case 'mock':
        sources.set('mock', createMockSource())
        break
      case 'github':
        sources.set(
          'github',
          createGitHubSource({ token: config.GITHUB_TOKEN, repos: config.GITHUB_REPOS }),
        )
        break
      case 'webhook':
        sources.set(
          'webhook',
          createWebhookSource({
            secret: config.WEBHOOK_SECRET,
            toleranceSeconds: config.WEBHOOK_TOLERANCE_SECONDS,
          }),
        )
        break
    }
  }

  return sources
}
