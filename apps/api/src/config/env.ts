import { SignalSourceId } from '@beacon/shared'
import { z } from 'zod'

import { requireDatabaseUrl } from './database-url.js'
import { loadDotenv } from './dotenv.js'

/**
 * Configuration is parsed and validated once, at boot. An invalid config is a
 * startup failure with a message naming the offending variable, never a surprise at
 * the first request that happens to need it.
 *
 * The cross-field rules at the bottom are the ones that actually earn their keep:
 * enabling an integration but forgetting its secret is the common mistake, and it
 * should fail on the ground rather than in the air.
 */

const CsvList = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )

const Blankable = z
  .string()
  .default('')
  .transform((s) => s.trim())

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    API_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
    SCORING_URL: z.url().default('http://127.0.0.1:8000'),

    SIGNAL_SOURCES: CsvList.pipe(z.array(SignalSourceId).min(1)),

    GITHUB_TOKEN: Blankable,
    GITHUB_REPOS: CsvList.pipe(
      z.array(z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be in owner/repo form')),
    ),

    WEBHOOK_SECRET: Blankable,
    WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),

    ANTHROPIC_API_KEY: Blankable,
    ANTHROPIC_MODEL: z.string().default('claude-sonnet-5'),
    ANTHROPIC_JUDGE_MODEL: z.string().default('claude-opus-5'),

    SLACK_TRANSPORT: z.enum(['mock', 'slack']).default('mock'),
    SLACK_BOT_TOKEN: Blankable,
    SLACK_CHANNEL_ID: Blankable,
  })
  .superRefine((env, ctx) => {
    if (env.SIGNAL_SOURCES.includes('github')) {
      if (env.GITHUB_TOKEN === '') {
        ctx.addIssue({
          code: 'custom',
          path: ['GITHUB_TOKEN'],
          message: 'is required when "github" is listed in SIGNAL_SOURCES',
        })
      }
      if (env.GITHUB_REPOS.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['GITHUB_REPOS'],
          message: 'must list at least one owner/repo when "github" is in SIGNAL_SOURCES',
        })
      }
    }

    // An unsigned webhook receiver is worse than a disabled one, so a missing
    // secret fails at boot instead of quietly accepting anything that arrives.
    if (env.SIGNAL_SOURCES.includes('webhook') && env.WEBHOOK_SECRET === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['WEBHOOK_SECRET'],
        message:
          'is required when "webhook" is listed in SIGNAL_SOURCES: the receiver will not accept unsigned requests',
      })
    }

    if (env.SLACK_TRANSPORT === 'slack') {
      if (env.SLACK_BOT_TOKEN === '') {
        ctx.addIssue({
          code: 'custom',
          path: ['SLACK_BOT_TOKEN'],
          message: 'is required when SLACK_TRANSPORT is "slack"',
        })
      }
      if (env.SLACK_CHANNEL_ID === '') {
        ctx.addIssue({
          code: 'custom',
          path: ['SLACK_CHANNEL_ID'],
          message: 'is required when SLACK_TRANSPORT is "slack"',
        })
      }
    }
  })

export type Env = z.infer<typeof EnvSchema>
export type Config = Env & { DATABASE_URL: string }

export class ConfigError extends Error {
  override readonly name = 'ConfigError'
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(source)

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n')
    throw new ConfigError(`Invalid configuration:\n${details}\n\nSee .env.example.`)
  }

  return { ...parsed.data, DATABASE_URL: requireDatabaseUrl(source) }
}

/** Boot-time entry point: load .env, then validate. */
export function bootstrapConfig(): Config {
  loadDotenv()
  return loadConfig()
}

/** True when live model calls are possible. Eval replay and the mock source do not need this. */
export function hasModelAccess(config: Config): boolean {
  return config.ANTHROPIC_API_KEY !== ''
}
