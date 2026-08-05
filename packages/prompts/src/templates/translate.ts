import { Audience } from '@beacon/shared'
import { z } from 'zod'

import { defineTemplate } from '../template.js'

/**
 * "Translate this for me": one technical item, explained for one named audience.
 *
 * The audience is not cosmetic. Each maps to a different question the reader is
 * actually asking, and the template renders different framing and a different
 * worked example per audience. Restating one explanation in three registers
 * would be a tone selector pretending to be a feature.
 */

export const TranslateInputSchema = z.object({
  audience: Audience,
  signal: z.object({
    title: z.string(),
    body: z.string().nullable(),
    kind: z.string(),
    project: z.string().nullable(),
    severity: z.string().nullable(),
    state: z.string(),
    labels: z.array(z.string()),
    dueAt: z.string().nullable(),
  }),
})
export type TranslateInput = z.infer<typeof TranslateInputSchema>

const AUDIENCE_FRAMING: Record<z.infer<typeof Audience>, { concern: string; example: string }> = {
  ceo: {
    concern: `You are explaining this to a chief executive. What they need is the business consequence: who is affected, what it costs if it is not fixed, and how long it will take. They do not need to know how the software works.

Answer in this shape:
1. What is happening, in one sentence.
2. Who it affects and how badly.
3. What happens if nobody acts.
4. What the team is doing about it.`,
    example:
      'Good: "Some customers cannot download their invoices. It affects about a dozen accounts on the largest plan. If it is not fixed this week, those customers will miss their own month-end deadlines."',
  },
  sales: {
    concern: `You are explaining this to a salesperson who may be asked about it by a customer or prospect. What they need is what is safe to say and safe to promise, and when.

Answer in this shape:
1. What a customer would notice.
2. What you can tell them truthfully today.
3. What you must not promise yet.
4. When there will be more to say.`,
    example:
      'Good: "A customer might see invoice downloads fail. You can say the team has identified the cause and is working on it. Do not give a fix date yet, because none has been committed."',
  },
  support: {
    concern: `You are explaining this to a support agent who is answering tickets about it right now. What they need is how to recognise it, what to tell the person in front of them, and what to do next.

Answer in this shape:
1. How to recognise this issue from what a customer reports.
2. What to tell the customer.
3. Any workaround that exists.
4. When to escalate.`,
    example:
      'Good: "If a customer says the invoice download spins and then fails, this is it. Tell them it is a known problem being worked on. They can request the invoice by email as a workaround. Escalate if the account is on the enterprise plan."',
  },
}

export const translateV1 = defineTemplate({
  id: 'translate',
  version: 'v1',
  description: 'Audience-specific plain-language explanation of one signal.',
  inputSchema: TranslateInputSchema,
  render(input) {
    const framing = AUDIENCE_FRAMING[input.audience]

    return {
      system: `You explain engineering work to people who do not read code.

${framing.concern}

Rules:
- Reading level grade 9 or below. Short sentences.
- No jargon. If a technical term is unavoidable, explain it in the same sentence.
- Only state facts present in the item you are given. If something is not stated, say it is not known rather than guessing.
- Four short paragraphs at most. No headings, no bullet lists.

${framing.example}`,
      user: `Explain this item:

Title: ${input.signal.title}
Type: ${input.signal.kind}
Project: ${input.signal.project ?? 'not recorded'}
Severity: ${input.signal.severity ?? 'not recorded'}
State: ${input.signal.state}
Labels: ${input.signal.labels.length === 0 ? 'none' : input.signal.labels.join(', ')}
Deadline: ${input.signal.dueAt ?? 'none'}

Details: ${input.signal.body ?? 'No further detail was recorded.'}`,
    }
  },
})
