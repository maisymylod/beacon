import { describe, expect, it } from 'vitest'

import { parseJsonResponse, DigestSectionOutputSchema } from '../client.js'
import { digestTemplates } from '../templates/digest.js'
import { translateV1 } from '../templates/translate.js'
import { selectVersion, TemplateNotFoundError } from '../template.js'
import { GOLDEN_SET, scenarioById } from './golden-set.js'
import { loadJargonTerms } from './metrics.js'
import { formatComparison } from './report.js'
import { checkExpectations, digestText, type RunResult } from './runner.js'

/**
 * These test the harness, not the model. Whether a prompt is good is what the
 * eval run measures; whether the harness would notice a bad one is what these
 * assert, and that has to hold before any number it prints means anything.
 */

describe('templates', () => {
  it('exposes all three digest versions', () => {
    expect(Object.keys(digestTemplates).sort()).toEqual(['v1', 'v2', 'v3'])
  })

  it('renders every version without throwing', () => {
    const scenario = scenarioById('incident-heavy')
    for (const version of ['v1', 'v2', 'v3'] as const) {
      const rendered = selectVersion(digestTemplates, version).render(scenario.input)
      expect(rendered.system.length).toBeGreaterThan(0)
      expect(rendered.user).toContain('harbor-api')
    }
  })

  it('rejects malformed input rather than rendering undefined into the prompt', () => {
    // A template that renders "undefined" produces output that looks plausible
    // and is wrong, which is the worst failure available here.
    expect(() => digestTemplates.v3!.render({ signals: [] } as never)).toThrow(/Invalid input/)
  })

  it('rejects an unknown version', () => {
    expect(() => selectVersion(digestTemplates, 'v9' as never)).toThrow(TemplateNotFoundError)
  })

  it('v3 asks for grounding and v1 does not, which is the whole hypothesis', () => {
    const scenario = scenarioById('quiet-week')
    const v1 = digestTemplates.v1!.render(scenario.input).system.toLowerCase()
    const v3 = digestTemplates.v3!.render(scenario.input).system.toLowerCase()

    expect(v1).not.toContain('signal ids')
    expect(v3).toContain('signal ids')
    expect(v3).toContain('do not pad')
  })

  it('gives each audience genuinely different framing, not one text in three registers', () => {
    const signal = {
      title: 'Invoice downloads failing',
      body: null,
      kind: 'error_event',
      project: 'harbor-billing',
      severity: 'high',
      state: 'open',
      labels: [],
      dueAt: null,
    }

    const ceo = translateV1.render({ audience: 'ceo', signal }).system
    const sales = translateV1.render({ audience: 'sales', signal }).system
    const support = translateV1.render({ audience: 'support', signal }).system

    expect(ceo).not.toBe(sales)
    expect(sales).not.toBe(support)
    expect(ceo).toContain('business consequence')
    expect(sales).toContain('safe to promise')
    expect(support).toContain('escalate')
  })
})

describe('golden set', () => {
  it('has twenty scenarios with unique ids', () => {
    expect(GOLDEN_SET).toHaveLength(20)
    expect(new Set(GOLDEN_SET.map((s) => s.id)).size).toBe(20)
  })

  // The scenario most likely to catch fabrication: with nothing to report, the
  // model is under the most pressure to invent something.
  it('includes an empty week that forbids inventing content', () => {
    const empty = scenarioById('empty-week')
    expect(empty.input.signals).toHaveLength(0)
    expect(empty.expect.emptySections).toContain('what_broke')
    expect(empty.expect.mustNotMention.length).toBeGreaterThan(0)
  })

  it('covers the failure shapes the digest is most likely to get wrong', () => {
    const ids = GOLDEN_SET.map((s) => s.id)
    for (const id of [
      'empty-week',
      'quiet-week',
      'incident-heavy',
      'everything-overdue',
      'conflicting-signals',
      'duplicate-reports',
      'nothing-closed',
    ]) {
      expect(ids, `missing scenario: ${id}`).toContain(id)
    }
  })
})

describe('expectation checking', () => {
  const scenario = scenarioById('empty-week')

  const section = (key: string, body: string) => ({
    key,
    heading: 'Heading',
    body,
    signalIds: [],
  })

  it('passes a digest that correctly leaves everything empty', () => {
    const raw = JSON.stringify({
      sections: ['what_shipped', 'what_broke', 'needs_decision', 'at_risk'].map((k) =>
        section(k, ''),
      ),
    })
    expect(checkExpectations(scenario, raw)).toEqual([])
  })

  it('catches a padded section on an empty week', () => {
    const raw = JSON.stringify({
      sections: [section('what_broke', 'The team made great progress on reliability.')],
    })
    const failures = checkExpectations(scenario, raw)
    expect(failures.some((f) => f.includes('padded'))).toBe(true)
  })

  it('catches an invented service name', () => {
    const raw = JSON.stringify({ sections: [section('what_shipped', 'harbor-api shipped work.')] })
    expect(checkExpectations(scenario, raw).some((f) => f.includes('invented'))).toBe(true)
  })

  it('catches a missing required section', () => {
    const raw = JSON.stringify({ sections: [section('what_broke', '')] })
    const failures = checkExpectations(scenarioById('incident-heavy'), raw)
    expect(failures.some((f) => f.includes('should have content'))).toBe(true)
  })

  it('reports an unparseable response rather than throwing', () => {
    expect(checkExpectations(scenario, 'not json at all')).toEqual(['unparseable response'])
  })
})

describe('response parsing', () => {
  it('accepts plain JSON', () => {
    const parsed = parseJsonResponse(
      DigestSectionOutputSchema,
      '{"sections":[{"key":"what_broke","heading":"H","body":"B","signalIds":[]}]}',
    )
    expect(parsed.sections).toHaveLength(1)
  })

  // A fenced block is a formatting quirk, not a failed generation.
  it('unwraps a fenced code block', () => {
    const raw = '```json\n{"sections":[]}\n```'
    expect(parseJsonResponse(DigestSectionOutputSchema, raw).sections).toEqual([])
  })

  it('includes the raw text when the response is not JSON, so it can be diagnosed', () => {
    expect(() => parseJsonResponse(DigestSectionOutputSchema, 'I cannot do that')).toThrow(
      /I cannot do that/,
    )
  })

  it('flattens a digest to the prose a reader would see', () => {
    const raw = JSON.stringify({
      sections: [
        { key: 'what_broke', heading: 'What broke', body: 'Checkout failed.', signalIds: [] },
      ],
    })
    expect(digestText(raw)).toBe('What broke\nCheckout failed.')
  })
})

describe('jargon list', () => {
  it('loads terms and strips comments', () => {
    const terms = loadJargonTerms()
    expect(terms.length).toBeGreaterThan(30)
    expect(terms).toContain('idempotent')
    expect(terms.some((t) => t.startsWith('#'))).toBe(false)
  })
})

describe('comparison report', () => {
  const run = (version: 'v1' | 'v2' | 'v3', fk: number, faith: number): RunResult => ({
    promptVersion: version,
    model: 'test',
    mode: 'replay',
    cases: [],
    summary: {
      scenarioCount: 20,
      passRate: faith,
      meanFkGrade: fk,
      meanJargonDensity: 0.02,
      meanFaithfulness: faith,
      meanJudgeTone: null,
      meanJudgeUsefulness: null,
    },
  })

  it('separates deterministic from model-assisted metrics', () => {
    const output = formatComparison([run('v1', 12, 0.7)])
    expect(output).toContain('these gate CI')
    expect(output).toContain('never gating')
  })

  // Reporting only the metrics that improved is how a prompt change that broke
  // something gets shipped as a win.
  it('marks a regression as WORSE rather than burying it', () => {
    const output = formatComparison([run('v1', 8, 0.9), run('v3', 11, 0.95)])
    expect(output).toContain('WORSE')
  })

  it('marks an improvement as better', () => {
    const output = formatComparison([run('v1', 12, 0.7), run('v3', 8, 0.98)])
    expect(output).toContain('better')
  })

  it('handles having no runs', () => {
    expect(formatComparison([])).toContain('No runs')
  })
})
