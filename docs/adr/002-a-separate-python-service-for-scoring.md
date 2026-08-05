# ADR-002: A separate Python service for scoring and text metrics

Status: accepted
Date: 2026-08-05

## Context

Two pieces of computation sit behind Beacon's user-facing claims.

The prioritisation engine turns signal attributes into a WSJF score with a deadline decay
term, and must be able to explain every number it produces. The evaluation harness
measures whether a generated digest is readable and factually faithful, which means
readability scoring, jargon detection, and grounding checks over text.

Both could be written in TypeScript alongside the API. Introducing a second language and
a second deployable unit is a real cost, and "we used Python because that is what people
use for this" is not a reason. The question is whether the boundary earns itself.

## Decision

Scoring and text metrics live in a separate Python service, `services/scoring`, exposed
over HTTP and consumed by the API.

The contract between them is not maintained by hand. `packages/shared` exports the
relevant zod schemas as JSON Schema, committed to the repository, and the Python service
asserts its pydantic models against those files in a contract test.

## Consequences

### Why the boundary is worth it

The scoring math is a pure function from inputs to a score and its derivation. Isolating
it behind a service boundary forces it to stay that way, because there is nothing else in
the process for it to reach into. It takes its inputs explicitly, including the current
time, which is what makes deadline decay testable rather than flaky at midnight. The
property tests that matter, such as "raising any cost-of-delay component never lowers the
total", are natural to express against a pure function and awkward against a method
entangled with an ORM.

The text metrics genuinely belong in Python. Readability scoring, tokenisation, and
claim-level grounding checks are the kind of work Python's ecosystem is built for, and
the harness needs to evolve independently of the API's request lifecycle.

Separating them also keeps a slow, CPU-bound workload off the process serving the UI. A
long evaluation run cannot block the triage board.

### What it costs

There is a network hop on the scoring path, and the API must handle the scoring service
being unavailable. `/health` reports scoring reachability separately for this reason.

There are two dependency sets, two test runners, and two things to start. `docker compose
up` hides that, but it is still true.

The contract can drift. This is the failure mode the JSON Schema export exists to prevent:
a change on either side that breaks the other fails the contract test in CI rather than
surfacing as a malformed response in production. This is deliberately not code generation.
Generating pydantic models from JSON Schema would add a build step and a generated
artifact to keep in sync, and the failure it prevents is the same one a test catches, in a
more useful place and with a clearer message.

### What was rejected

**Scoring in the API process.** Simplest by some distance, and defensible. Rejected
because the text metrics still want Python, and having one service call Python for
readability while doing scoring inline would put related logic in two languages for no
reason. If the evaluation harness did not exist, this would probably be the right answer.

**A shared library rather than a service.** Calling Python from Node in-process, through a
subprocess or a binding layer, avoids the network hop but replaces it with process
management, serialisation across the boundary anyway, and a harder deployment story.

**Three services, splitting scoring from metrics.** They share tokenisation and numeric
helpers, neither scales independently of the other, and separating them would be
microservice theatre.
