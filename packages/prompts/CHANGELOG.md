# Digest prompt changelog

Three versions of the weekly digest prompt, kept in the repository rather than
replaced. The comparison between them is the evidence that iteration achieved
something; without it, "we improved the prompt" is an assertion.

Each entry records what changed, the hypothesis behind it, and what the numbers
did, **including regressions**. A revision that fixed one thing and broke another
is the more useful result to record, and dropping it would make this document a
sales pitch instead of a log.

## How to read the numbers

Two kinds, never blended:

- **Deterministic** (reading level, jargon density, exact-match grounding).
  Arithmetic, no model involved, identical on every run. These gate CI.
- **Model-assisted** (claim tracing, judge tone and usefulness). Real signal,
  real run-to-run variance. Reported and charted, gating nothing.
  See [ADR-003](../../docs/adr/003-prompt-versioning-and-what-gates-ci.md).

Measured over the 20-scenario golden set in `src/eval/golden-set.ts`. Regenerate
with `pnpm eval --record` (needs `ANTHROPIC_API_KEY`), then replay with
`pnpm eval`.

---

## Status of the measurements

> **The numbers below are not yet filled in.** No live generation run has been
> made against this repository, because no Anthropic API key has been available
> to it.
>
> Everything else is complete and exercised: the three prompt versions, the
> golden set, the deterministic metrics, the judge, the runner, and the
> comparison table. What is missing is one `pnpm eval --record` run to produce
> the recorded generations the table is computed from.
>
> The hypotheses below were written **before** any run, which is the useful order
> to write them in. They are predictions, and they are recorded here so that a
> later run can contradict them. Filling this table in with plausible-looking
> numbers would be fabricating the single artifact this document exists to
> provide, so the cells stay empty until a real run fills them.

To fill it in:

```bash
echo 'ANTHROPIC_API_KEY="sk-ant-..."' >> .env
make scoring          # the deterministic metrics live in the Python service
pnpm eval --record --judge
```

| Version | Pass rate | FK grade | Jargon | Grounded (exact) | Tone | Usefulness |
| ------- | --------- | -------- | ------ | ---------------- | ---- | ---------- |
| v1      | —         | —        | —      | —                | —    | —          |
| v2      | —         | —        | —      | —                | —    | —          |
| v3      | —         | —        | —      | —                | —    | —          |

Targets: FK grade ≤ 9, jargon ≤ 3%, grounded = 100%.

---

## v1 — baseline

**What it is.** A single instruction to summarise the week for non-technical
stakeholders. No structure, no reading-level target, no grounding requirement.

**Why it exists.** To be beaten. A prompt with no constraints establishes what
the model does unprompted, which is the only way the later versions' gains can be
attributed to anything. Shipping v2 alone would leave "compared to what?"
unanswered.

**Predicted weaknesses.**

1. Long. No length guidance, so the model writes as much as it likes.
2. Jargon passes straight through from the signal titles.
3. Invented connective narrative — "the team made great progress on
   reliability" — that reads well and is supported by nothing.

**Predicted numbers.** Reading level well above the grade 9 target, jargon over
3%, and grounding meaningfully below 100%.

---

## v2 — structure and constraints

**Changed from v1.**

- Fixed sections with definitions: what shipped, what broke, what needs a
  decision, what is at risk.
- Explicit reading level (grade 9) and sentence-length guidance.
- A banned-term list covering the jargon most likely to leak from signal titles.
- Signals passed as structured JSON with ids rather than as prose.

**Hypothesis.** Structure and the banned list fix length and jargon. Grounding
does **not** improve, because nothing here actually requires a claim to be
supported by a signal: the model is told how to write, not what it may assert.

**What would falsify it.** If grounding rises substantially between v1 and v2,
the reasoning above is wrong and the improvement came from something other than
the constraints — most likely that structure incidentally leaves less room for
invented narrative. That would be worth knowing and would change what v3 should
try.

---

## v3 — grounding and audience

**Changed from v2.**

- Every section must list the signal ids supporting it.
- Explicit prohibition on stating a number, date, or name absent from the
  signals, and on explaining _why_ something happened unless a signal says why.
- A worked contrast between a good bullet and a bad one, where the bad example is
  the exact failure mode v1 was predicted to have.
- Explicit permission to return a section empty rather than pad it.

**Hypothesis.** Grounding rises sharply. Reading level improves modestly, since
citing a specific signal tends to produce a concrete sentence rather than an
abstract one.

**Predicted regression, stated before measuring.** Forcing citations may make the
tone stilted — a digest that reads like a compliance report rather than a
colleague explaining the week. The judge exists to catch this, and if tone drops
between v2 and v3 that is a real cost of the grounding gain, not a rounding
error. It gets recorded here either way.

The empty-week scenario is the one to watch: with no signals at all, v3's
"return it empty, do not pad" instruction is doing the most work, and it is the
scenario where v1 is most likely to invent an entire week of activity.

---

## Notes for whoever runs this next

- Re-record after **any** prompt edit. CI replays recordings, so a prompt changed
  without re-recording produces a green run that validated the old output.
- The judge needs `--judge` explicitly. It costs real tokens and gates nothing,
  so it is off by default.
- If a scenario fails, the report names it and the reason. Read the failing
  scenario before touching the prompt: the empty-week and quiet-week cases fail
  for genuinely different reasons than the incident-heavy ones, and the fixes
  point in opposite directions.
