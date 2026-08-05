# Beacon

Deadline-aware triage for engineering signal, and plain-English digests for the people who
cannot read it.

Engineering teams emit signal faster than anyone can triage it. Issues, pull requests,
review requests, error events, and support tickets arrive on separate surfaces with
separate notions of urgency. Two failures follow: the wrong things get worked on first,
and non-technical stakeholders have no idea what is happening without an engineer stopping
work to translate.

Beacon does two things about that.

**Triage.** Ingests signals from multiple sources, normalises them, and ranks them with a
WSJF score that escalates as a deadline approaches. Every number carries its own
derivation, because an unexplainable priority score gets ignored the first time someone
disagrees with it.

**Translate.** Generates a weekly digest for non-technical readers, with an evaluation
harness that measures whether the output is actually readable and factually faithful to
the signals it claims to summarise.

> **Status: in progress.** Phase 1 of 6 is complete: the workspace, the shared contract
> package, storage, and seeded data. Ingestion, scoring, the LLM layer, the frontend, and
> the integrations are not built yet. `TODO.md` tracks what is done and what is not.

## Architecture

```
                     +---------------------------+
                     |  apps/web                 |
                     |  React 18 + Vite + TW     |
                     |  triage | composer | eval |
                     +-------------+-------------+
                                   | REST + SSE
                     +-------------v-------------+
   GitHub  --pull--> |  apps/api                 |
   Webhook --push--> |  Fastify + Prisma         | --> Anthropic API
   Mock    --seed--> |  ingest | digest | serve  | --> Slack (or mock transport)
                     +-------------+-------------+
                                   | HTTP (JSON Schema contract)
                     +-------------v-------------+
                     |  services/scoring         |
                     |  FastAPI + Python 3.13    |
                     |  WSJF | readability |     |
                     |  faithfulness             |
                     +---------------------------+

   packages/shared    zod schemas, the contract authority for all three units
   packages/prompts   versioned templates + eval harness
```

Three deployable units. `packages/shared` holds every wire type as a zod schema, with
TypeScript types inferred from it and JSON Schema exported for the Python service to
assert its own models against, so the two languages cannot drift apart silently.

## Quickstart

Requires Node 24 (see `.nvmrc`) and pnpm.

```bash
git clone https://github.com/maisymylod/beacon.git
cd beacon
cp .env.example .env
pnpm install
pnpm db:deploy
pnpm seed
```

`db:deploy` applies the committed migrations. `db:migrate` is the one that _creates_ a
migration and belongs in a schema change, not a first run.

That is a complete install. It needs no API keys and starts no database server: storage is
a single SQLite file, and the mock signal source provides a full week of realistic data.

```bash
pnpm test        # vitest across the workspace
pnpm typecheck   # tsc project references
pnpm lint        # eslint, type-checked, no-explicit-any as an error
```

## Why these tradeoffs

**SQLite, not Postgres, everywhere including production.** The workload is one team's
signals, one writer, and simple indexed reads. What that buys is a clean clone that runs
with nothing installed, no port bound, and nothing on the host to collide with, plus tests
that build a real migrated database per test in milliseconds. What it costs is real: no
native enums, no array columns, no case-insensitive collation, and a hard single-writer
ceiling. Those consequences are designed around rather than hidden, and the conditions
under which the decision should be revisited are written down.
See [ADR-001](docs/adr/001-sqlite-over-a-database-server.md).

**A separate Python service for scoring.** Not because Python is the obvious choice for
analytics, but because isolating the scoring math behind a service boundary forces it to
stay a pure function of its inputs, including the clock. That is what makes deadline decay
testable rather than flaky at midnight. The contract is enforced by a test, not by
convention. See [ADR-002](docs/adr/002-a-separate-python-service-for-scoring.md).

**Deterministic metrics gate CI; model-scored ones do not.** Readability, jargon density,
and exact-match faithfulness fail the build. Tone, usefulness, and claim-level faithfulness
are measured on every run, charted across prompt versions, and gate nothing. A threshold on
a metric that varies between identical runs produces builds that fail for no actionable
reason, and the reliable outcome is that someone disables the check within a month.
See [ADR-003](docs/adr/003-prompt-versioning-and-what-gates-ci.md).

**Faithfulness is two numbers that are never blended.** Exact matching of numbers, dates,
ids, and entity names involves no model and cannot itself hallucinate, which is why it is
the layer worth gating on at a threshold of 1.0. Claim-level tracing catches what exact
matching cannot, but it uses a model. Averaging them would hide which one moved.

**No default database URL, ever.** `DATABASE_URL` has no fallback, and a value that is not
a `file:` URL is a startup failure rather than a warning. A developer machine usually has
an unrelated database listening on a default port, and a tool that quietly finds one can
quietly write to it.

**JSON columns never touch a bare `JSON.parse`.** SQLite has no array type, so lists are
stored as text and read back through a zod schema. `JSON.parse` returns `any`, which
defeats strict mode at exactly the least trustworthy point in the system and then spreads
through everything downstream.

## What a green CI run does and does not prove

The evaluation suite runs in CI against recorded model outputs, so it needs no API key and
has no run-to-run variance. That proves the harness works and the deterministic metrics are
correctly computed against those recordings. It does not re-prove the model's current
behaviour, because CI never calls the model. Recordings are regenerated deliberately by a
human, not automatically.

## Repository layout

```
apps/api            Fastify API, ingestion, Prisma, digest generation
apps/web            React frontend                                     (phase 5)
services/scoring    FastAPI scoring engine and text metrics            (phase 3)
packages/shared     zod schemas and JSON Schema export
packages/prompts    versioned prompt templates and the eval harness    (phase 4)
docs/adr            architecture decision records
SPEC.md             full technical specification
TODO.md             running task list
```

## Documentation

- [SPEC.md](SPEC.md), the full specification: data model, API surface, adapter interface,
  scoring formula with worked examples, and the prompt plan
- [ADR-001](docs/adr/001-sqlite-over-a-database-server.md), SQLite over a database server
- [ADR-002](docs/adr/002-a-separate-python-service-for-scoring.md), a separate Python
  service for scoring
- [ADR-003](docs/adr/003-prompt-versioning-and-what-gates-ci.md), prompt versioning and
  what gates CI
- [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT. See [LICENSE](LICENSE).
