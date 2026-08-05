# ADR-003: Prompt versioning, and why the judge informs rather than gates

Status: accepted
Date: 2026-08-05

## Context

Beacon generates a plain-English digest for people who cannot read the underlying signals
and therefore cannot check the output. That makes quality a correctness concern rather
than a matter of taste, and "the output looked good when I tried it" is not a measurement.

Four measurements are available, and they are not the same kind of thing:

1. **Flesch-Kincaid grade level.** Deterministic arithmetic over sentence and syllable
   counts. Same input, same number, every time.
2. **Jargon density.** Deterministic matching against a checked-in term list.
3. **Faithfulness.** Two layers. Exact matching of numbers, dates, ids, and entity names
   against the source signals is deterministic. Decomposing prose into atomic claims and
   tracing each one needs a model.
4. **Tone and usefulness.** A judgement call, scored by a model against a rubric.

Treating these as interchangeable inputs to a single quality number would be convenient
and wrong.

## Decision

**Prompts are versioned artifacts.** Templates live in `packages/prompts` as typed modules
addressed by `(id, version)`, never as string literals in application code. Every `Digest`
and `EvalRun` records the version that produced it, so any stored output can be traced to
the exact template that generated it. Old versions stay in the repository rather than
being replaced, because the comparison between them is the evidence that iteration
achieved anything.

**Deterministic metrics gate CI. Model-scored metrics are reported and do not gate.**

`EVAL_THRESHOLDS` contains exactly three entries: maximum Flesch-Kincaid grade, maximum
jargon density, and minimum deterministic faithfulness. Tone, usefulness, and claim-level
faithfulness appear in every report and on the eval dashboard, but no build fails on them.

**CI replays recorded generations.** Live runs are recorded to fixtures and committed. CI
runs `pnpm eval --replay` against those recordings, so it needs no API key and has no
run-to-run variance. Recordings are regenerated deliberately by a human running
`pnpm eval --record`, never automatically.

**Faithfulness is never reported as one number.** The deterministic and model-assisted
layers stay separate in the schema, the database, the report table, and the dashboard.

## Consequences

### Why the judge does not gate

A model-scored metric varies between identical runs. A threshold on a varying signal
produces builds that fail for no reason a developer can act on, and the reliable outcome
is that within a month someone disables the check or retries until it passes. Either way
the signal is gone, and worse, the disabled check is still in the repository implying a
guarantee that no longer exists.

A gate should be something a developer can act on deterministically. "Grade level is 10.2,
target is 9" is actionable. "The judge scored tone 3 instead of 4" is not.

This is not a claim that tone does not matter. It matters enough to measure on every run
and chart across versions. The prompt iteration plan explicitly predicts that v3's forced
citations may make the tone stilted, and the judge is how that gets caught. It is caught
by a person reading the comparison table, which is the appropriate reviewer for a
judgement call.

### Why faithfulness stays two numbers

The deterministic layer cannot hallucinate, because no model is involved. It catches the
most damaging failure mode, which is a confidently stated wrong specific: a number, a
date, a service name that appears nowhere in the source. That is the layer worth gating
on, and the threshold is 1.0, because a digest containing a fabricated specific is not
slightly worse, it is unusable.

The claim layer catches things exact matching cannot, such as a causal claim that no
signal supports. It uses a model, so it carries the same variance problem as the judge.

Averaging the two would produce a number that moves for two unrelated reasons and hides
which. If a prompt revision improved deterministic grounding while degrading claim
tracing, a blended score might not move at all.

### What CI actually proves

A green CI run proves the harness works, the deterministic metrics are correctly computed,
and the recorded outputs still satisfy the thresholds. It does not re-prove the model's
current behaviour, because it never calls the model. That limit is stated in the README
rather than left for someone to infer from a green check.

### Costs

Recorded fixtures go stale. A prompt edited without re-recording produces a CI run that
validates the old output, so re-recording is part of changing a prompt rather than an
afterthought.

Keeping three prompt versions means maintaining code paths nothing calls in production.
That is accepted deliberately: the iteration history is a deliverable, not scaffolding.

Committing generated fixtures adds noise to diffs.
