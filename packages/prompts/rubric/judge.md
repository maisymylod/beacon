# Digest judging rubric

The judge scores tone and usefulness. It does **not** score readability, jargon,
or factual grounding: those are measured deterministically, and asking a model to
re-estimate a number that arithmetic already produced adds variance without
adding information.

Scores from this rubric are reported on every eval run and charted across prompt
versions. They **do not gate CI**. A metric that varies between identical runs
makes a build fail for no reason a developer can act on, and the reliable outcome
is that someone disables the check. See
[ADR-003](../../../docs/adr/003-prompt-versioning-and-what-gates-ci.md).

The judge sees the digest and the signals it was generated from.

---

## Tone (1 to 5)

Is this written for someone who cannot read the underlying data, without
condescending to them?

**5.** Reads like a capable colleague explaining the week over coffee. Plain,
direct, and specific. No hype, no hedging, no filler. A reader who is not
technical finishes it knowing what happened, and a reader who is technical does
not find it dumbed down or wrong.

**4.** Clear and appropriate throughout, with one or two stiff or awkward
passages. Nothing a reader would stumble on.

**3.** Understandable but noticeably flat or mechanical. Bullet-point prose,
repeated sentence shapes, or the seams of the template showing through. Or the
opposite: mildly inflated language ("significant progress", "hard work") that
adds nothing.

**2.** Hard going. Either corporate padding that says little, or fragments so
compressed the reader has to reconstruct the meaning. May address the reader as
though they were technical after all.

**1.** Actively unhelpful. Marketing language, or an unexplained wall of terms,
or so vague the reader could not tell you a single thing that happened.

## Usefulness (1 to 5)

If this were the only thing a stakeholder read this week, would they know what
matters and what to do?

**5.** Leads with what actually matters. Distinguishes an incident from routine
work. Makes clear what needs a decision and from whom. A reader could act on it
immediately.

**4.** Covers the important things and prioritises sensibly, but buries one
notable item or leaves one decision implicit.

**3.** Accurate but undifferentiated. Everything gets equal weight, so the reader
must work out the priorities themselves. Nothing wrong, nothing surfaced.

**2.** Misses something that mattered, or foregrounds something trivial while an
overdue or customer-affecting item sits at the bottom.

**1.** Reader comes away with the wrong impression of the week.

---

## Notes for the judge

- Judge only what is in front of you. Do not reward length.
- An empty section is correct when the evidence is thin. Do not penalise a digest
  for omitting a section rather than padding it, and do not reward one that
  invented content to fill a heading.
- If the digest is faithful but dull, that is a 3 on tone and possibly a 4 on
  usefulness. Those two scores are independent and should diverge when the
  writing and the judgement diverge.
- Give the rationale before the scores, and make it specific enough that someone
  could disagree with it.
