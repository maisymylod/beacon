import { z } from 'zod'

/**
 * SQLite has no native enum type, so every enum-like column is stored as TEXT.
 * These unions are the authority for what those columns may contain, and they
 * are validated at every boundary: on ingest, on read, and on the wire.
 * The database is deliberately not the type system here.
 */

export const SignalSourceId = z.enum(['github', 'webhook', 'mock'])
export type SignalSourceId = z.infer<typeof SignalSourceId>

export const SignalKind = z.enum([
  'issue',
  'pull_request',
  'review_request',
  'error_event',
  'support_ticket',
])
export type SignalKind = z.infer<typeof SignalKind>

export const SignalState = z.enum(['open', 'closed'])
export type SignalState = z.infer<typeof SignalState>

export const Severity = z.enum(['critical', 'high', 'medium', 'low'])
export type Severity = z.infer<typeof Severity>

export const Audience = z.enum(['ceo', 'sales', 'support'])
export type Audience = z.infer<typeof Audience>

export const SyncStatus = z.enum(['running', 'succeeded', 'failed', 'partial'])
export type SyncStatus = z.infer<typeof SyncStatus>

/** The pipeline stage a payload died at. Determines whether a replay can succeed. */
export const DeadLetterStage = z.enum(['verify', 'normalize', 'persist', 'score'])
export type DeadLetterStage = z.infer<typeof DeadLetterStage>

export const DigestStatus = z.enum(['draft', 'sent'])
export type DigestStatus = z.infer<typeof DigestStatus>

export const DigestSectionKey = z.enum(['what_shipped', 'what_broke', 'needs_decision', 'at_risk'])
export type DigestSectionKey = z.infer<typeof DigestSectionKey>

export const DeliveryChannel = z.enum(['slack', 'mock'])
export type DeliveryChannel = z.infer<typeof DeliveryChannel>

export const DeliveryStatus = z.enum(['pending', 'sent', 'failed'])
export type DeliveryStatus = z.infer<typeof DeliveryStatus>

/** Whether a score used derived inputs, human overrides, or a mix of both. */
export const ScoreInputSource = z.enum(['derived', 'override', 'mixed'])
export type ScoreInputSource = z.infer<typeof ScoreInputSource>

export const PromptVersion = z.enum(['v1', 'v2', 'v3'])
export type PromptVersion = z.infer<typeof PromptVersion>

/** Live runs call the model. Replay runs read recorded generations, so CI is deterministic. */
export const EvalMode = z.enum(['live', 'replay'])
export type EvalMode = z.infer<typeof EvalMode>

export const ClaimVerdict = z.enum(['supported', 'partial', 'unsupported'])
export type ClaimVerdict = z.infer<typeof ClaimVerdict>
