import { describe, expect, it } from 'vitest'

import { ConfigError, hasModelAccess, loadConfig } from './env.js'

const minimal = { DATABASE_URL: 'file:./beacon.db' }

describe('loadConfig', () => {
  it('runs from nothing but a database URL, which is what .env.example promises', () => {
    const config = loadConfig(minimal)
    expect(config.SIGNAL_SOURCES).toEqual(['mock'])
    expect(config.SLACK_TRANSPORT).toBe('mock')
    expect(config.API_PORT).toBe(8787)
    expect(config.SCORING_URL).toBe('http://127.0.0.1:8000')
    expect(config.WEBHOOK_TOLERANCE_SECONDS).toBe(300)
  })

  // Clearing a line in .env is the ordinary way to fall back to a default. Before
  // this, a blank API_PORT coerced to 0 and failed with "expected number to be >=1",
  // which points at the wrong problem.
  it.each([
    ['API_PORT', 'API_PORT', 8787],
    ['WEBHOOK_TOLERANCE_SECONDS', 'WEBHOOK_TOLERANCE_SECONDS', 300],
  ])('treats a blank %s as absent and applies the default', (_label, key, expected) => {
    const config = loadConfig({ ...minimal, [key]: '' })
    expect(config[key as 'API_PORT' | 'WEBHOOK_TOLERANCE_SECONDS']).toBe(expected)
  })

  it('treats a blank SCORING_URL as absent rather than an invalid URL', () => {
    expect(loadConfig({ ...minimal, SCORING_URL: '' }).SCORING_URL).toBe('http://127.0.0.1:8000')
  })

  it('treats a blank SIGNAL_SOURCES as absent and falls back to the mock source', () => {
    expect(loadConfig({ ...minimal, SIGNAL_SOURCES: '   ' }).SIGNAL_SOURCES).toEqual(['mock'])
  })

  it('treats a blank model name as absent', () => {
    expect(loadConfig({ ...minimal, ANTHROPIC_MODEL: '' }).ANTHROPIC_MODEL).toBe('claude-sonnet-5')
  })

  it('still rejects a genuinely invalid value rather than silently defaulting', () => {
    expect(() => loadConfig({ ...minimal, API_PORT: 'eight' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...minimal, SCORING_URL: 'not-a-url' })).toThrow(ConfigError)
  })

  it('rejects an unknown signal source instead of ignoring it', () => {
    expect(() => loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock,jira' })).toThrow(ConfigError)
  })

  it('rejects a list of only separators, which is a typo rather than an omission', () => {
    expect(() => loadConfig({ ...minimal, SIGNAL_SOURCES: ',,,' })).toThrow(ConfigError)
  })

  it('trims whitespace in comma separated lists', () => {
    const config = loadConfig({
      ...minimal,
      SIGNAL_SOURCES: ' mock , webhook ',
      WEBHOOK_SECRET: 's',
    })
    expect(config.SIGNAL_SOURCES).toEqual(['mock', 'webhook'])
  })

  it('rejects a port outside the valid range', () => {
    expect(() => loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock', API_PORT: '70000' })).toThrow(
      ConfigError,
    )
  })
})

describe('cross-field rules', () => {
  // Enabling an integration but forgetting its secret is the common mistake, and it
  // should fail on the ground rather than in the air.
  it('refuses to enable the webhook source without a signing secret', () => {
    expect(() => loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock,webhook' })).toThrow(
      /WEBHOOK_SECRET/,
    )
  })

  it('accepts the webhook source once a secret is present', () => {
    const config = loadConfig({
      ...minimal,
      SIGNAL_SOURCES: 'webhook',
      WEBHOOK_SECRET: 'shhh',
    })
    expect(config.SIGNAL_SOURCES).toEqual(['webhook'])
  })

  it('refuses to enable the github source without a token', () => {
    expect(() =>
      loadConfig({ ...minimal, SIGNAL_SOURCES: 'github', GITHUB_REPOS: 'acme/widgets' }),
    ).toThrow(/GITHUB_TOKEN/)
  })

  it('refuses to enable the github source without any repositories', () => {
    expect(() => loadConfig({ ...minimal, SIGNAL_SOURCES: 'github', GITHUB_TOKEN: 't' })).toThrow(
      /GITHUB_REPOS/,
    )
  })

  it('rejects a malformed repository reference', () => {
    expect(() =>
      loadConfig({
        ...minimal,
        SIGNAL_SOURCES: 'github',
        GITHUB_TOKEN: 't',
        GITHUB_REPOS: 'not-a-repo',
      }),
    ).toThrow(/owner\/repo/)
  })

  it('refuses the real Slack transport without a token and channel', () => {
    expect(() =>
      loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock', SLACK_TRANSPORT: 'slack' }),
    ).toThrow(/SLACK_BOT_TOKEN/)
  })

  it('reports every problem at once rather than one per restart', () => {
    try {
      loadConfig({ ...minimal, SIGNAL_SOURCES: 'github,webhook', SLACK_TRANSPORT: 'slack' })
      expect.unreachable('should have thrown')
    } catch (error) {
      const message = String(error)
      expect(message).toContain('GITHUB_TOKEN')
      expect(message).toContain('GITHUB_REPOS')
      expect(message).toContain('WEBHOOK_SECRET')
      expect(message).toContain('SLACK_BOT_TOKEN')
      expect(message).toContain('SLACK_CHANNEL_ID')
    }
  })
})

describe('hasModelAccess', () => {
  it('is false with no key, which is the supported zero-key install', () => {
    expect(hasModelAccess(loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock' }))).toBe(false)
  })

  it('is true once a key is present', () => {
    const config = loadConfig({ ...minimal, SIGNAL_SOURCES: 'mock', ANTHROPIC_API_KEY: 'sk-test' })
    expect(hasModelAccess(config)).toBe(true)
  })
})
