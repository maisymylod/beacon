import { z } from 'zod'
import {
  Audience,
  DeliveryChannel,
  DeliveryStatus,
  DigestSectionKey,
  DigestStatus,
  PromptVersion,
} from './enums.js'
import { Cuid, IsoDateTime } from './primitives.js'

/**
 * Sections are rows rather than one blob of markdown. That is what makes
 * "regenerate this section" a real operation instead of a string splice, and it
 * lets a human edit survive regeneration of a neighbouring section.
 */
export const DigestSectionSchema = z.object({
  id: Cuid,
  digestId: Cuid,
  key: DigestSectionKey,
  heading: z.string(),
  body: z.string(),
  order: z.number().int().nonnegative(),
  /** Signals this section's claims are grounded in. Drives the faithfulness check. */
  signalIds: z.array(Cuid),
  editedByHuman: z.boolean(),
})
export type DigestSection = z.infer<typeof DigestSectionSchema>

export const DigestSchema = z.object({
  id: Cuid,
  periodStart: IsoDateTime,
  periodEnd: IsoDateTime,
  promptVersion: PromptVersion,
  model: z.string(),
  status: DigestStatus,
  createdAt: IsoDateTime,
  sections: z.array(DigestSectionSchema),
})
export type Digest = z.infer<typeof DigestSchema>

export const CreateDigestInputSchema = z
  .object({
    periodStart: IsoDateTime,
    periodEnd: IsoDateTime,
    promptVersion: PromptVersion.optional(),
  })
  .refine((v) => new Date(v.periodStart) < new Date(v.periodEnd), {
    message: 'periodStart must be before periodEnd',
    path: ['periodStart'],
  })
export type CreateDigestInput = z.infer<typeof CreateDigestInputSchema>

export const EditSectionInputSchema = z.object({
  heading: z.string().min(1).max(200).optional(),
  body: z.string().max(10_000),
})
export type EditSectionInput = z.infer<typeof EditSectionInputSchema>

export const DeliverySchema = z.object({
  id: Cuid,
  digestId: Cuid,
  channel: DeliveryChannel,
  status: DeliveryStatus,
  attempts: z.number().int().nonnegative(),
  responseJson: z.string().nullable(),
  sentAt: IsoDateTime.nullable(),
})
export type Delivery = z.infer<typeof DeliverySchema>

export const SendDigestInputSchema = z.object({
  channel: DeliveryChannel,
})
export type SendDigestInput = z.infer<typeof SendDigestInputSchema>

/**
 * Audience is not cosmetic. Each maps to a distinct concern, and the prompt
 * template renders different framing per audience rather than restating one
 * explanation in three registers.
 */
export const TranslateInputSchema = z.object({
  signalId: Cuid,
  audience: Audience,
})
export type TranslateInput = z.infer<typeof TranslateInputSchema>
