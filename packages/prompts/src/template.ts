import type { PromptVersion } from '@beacon/shared'
import type { z } from 'zod'

/**
 * A prompt is a versioned artifact, not a string literal.
 *
 * Every template is addressed by `(id, version)` and every generated digest
 * records which one produced it, so any stored output can be traced back to the
 * exact prompt that made it. Old versions stay in the repository rather than
 * being replaced: the comparison between them is the evidence that iteration
 * achieved anything, and without it "we improved the prompt" is an assertion.
 *
 * Inputs are validated by zod before rendering. A template that silently renders
 * `undefined` into the prompt produces output that looks plausible and is wrong,
 * which is the worst failure mode available here.
 */

export type Rendered = {
  system: string
  user: string
}

export type Template<TInput> = {
  readonly id: string
  readonly version: PromptVersion
  readonly description: string
  render(input: TInput): Rendered
}

export function defineTemplate<TSchema extends z.ZodType>(spec: {
  id: string
  version: PromptVersion
  description: string
  inputSchema: TSchema
  render(input: z.infer<TSchema>): Rendered
}): Template<z.infer<TSchema>> {
  return {
    id: spec.id,
    version: spec.version,
    description: spec.description,
    render(input) {
      const parsed = spec.inputSchema.safeParse(input)
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join('.') || '<root>'} ${i.message}`)
          .join('; ')
        throw new Error(`Invalid input for ${spec.id}@${spec.version}: ${issues}`)
      }
      return spec.render(parsed.data)
    },
  }
}

export class TemplateNotFoundError extends Error {
  override readonly name = 'TemplateNotFoundError'
}

/** Resolves a template by version, so callers never hold a direct import to one. */
export function selectVersion<T>(
  templates: Record<string, Template<T>>,
  version: PromptVersion,
): Template<T> {
  const template = templates[version]
  if (template === undefined) {
    throw new TemplateNotFoundError(
      `No template for version ${version}. Available: ${Object.keys(templates).join(', ')}`,
    )
  }
  return template
}
