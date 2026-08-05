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

/**
 * A blank environment variable means "not set", not "set to empty".
 *
 * Commenting out or clearing a line in .env is the ordinary way to fall back to a
 * default, and without this an empty API_PORT coerces to 0 and fails with "expected
 * number to be >=1", which points at the wrong problem entirely. Anything that has
 * a default therefore treats blank as absent.
 */
const blankAsAbsent = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

function csvList(fallback = '') {
  return z.preprocess(
    blankAsAbsent,
    z
      .string()
      .default(fallback)
      .transform((s) =>
        s
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part.length > 0),
      ),
  )
}

function numeric(fallback: number, min: number, max: number) {
  return z.preprocess(blankAsAbsent, z.coerce.number().int().min(min).max(max).default(fallback))
}

function withDefault<T extends z.ZodType>(schema: T) {
  return z.preprocess(blankAsAbsent, schema)
}

/**
 * Credentials are genuinely optional, so blank stays blank rather than becoming a
 * default. The cross-field rules below decide when a blank one is fatal.
 */
const Blankable = z
  .string()
  .default('')
  .transform((s) => s.trim())

const EnvSchema = z
  .object({
    NODE_ENV: withDefault(z.enum(['development', 'test', 'production']).default('development')),
    LOG_LEVEL: withDefault(
      z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    ),

    API_PORT: numeric(8787, 1, 65535),
    SCORING_URL: withDefault(z.url().default('http://127.0.0.1:8000')),

    // Defaults to the mock source so a checkout with no .env at all still runs,
    // which is what .env.example promises.
    SIGNAL_SOURCES: csvList('mock').pipe(z.array(SignalSourceId).min(1)),

    GITHUB_TOKEN: Blankable,
    GITHUB_REPOS: csvList().pipe(
      z.array(z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be in owner/repo form')),
    ),

    WEBHOOK_SECRET: Blankable,
    WEBHOOK_TOLERANCE_SECONDS: numeric(300, 1, 3600),

    ANTHROPIC_API_KEY: Blankable,
    ANTHROPIC_MODEL: withDefault(z.string().default('claude-sonnet-5')),
    ANTHROPIC_JUDGE_MODEL: withDefault(z.string().default('claude-opus-5')),

    SLACK_TRANSPORT: withDefault(z.enum(['mock', 'slack']).default('mock')),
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
