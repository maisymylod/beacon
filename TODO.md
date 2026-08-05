# Beacon: task list

Running list, updated as work proceeds. Each phase lands as one reviewable pull request
with small conventional commits inside it.

Legend: `[ ]` todo, `[~]` in progress, `[x]` done, `[!]` blocked

---

## Phase 0: specification

- [x] Settle open decisions with review (storage, repo visibility, Python version, LLM key)
- [x] Write `SPEC.md`
- [x] Write `TODO.md`
- [~] **Awaiting review of `SPEC.md` before any implementation code is written**

Blocking questions raised in SPEC section 13: golden set size, derivation rule opinions,
overdue saturation cap.

---

## Phase 1: scaffold, contracts, storage

- [ ] pnpm workspace, `tsconfig.base.json`, shared eslint and prettier config
- [ ] `packages/shared`: zod schemas for every wire type, inferred TS types
- [ ] JSON Schema export from zod, consumed by the Python service as pydantic models
- [ ] Prisma schema (SQLite) covering every entity in SPEC section 4
- [ ] WAL mode enabled, initial migration
- [ ] Seed script: invented engineering org, deterministic fixture signals
- [ ] `.env.example` complete, config parsed and validated by zod at boot
- [ ] Verify: `pnpm typecheck`, `pnpm lint`, `pnpm test` all clean

## Phase 2: ingestion

- [ ] `SignalSource` interface and adapter registry
- [ ] Mock adapter (seeded, zero keys, default for compose)
- [ ] GitHub adapter via Octokit: issues, PRs, review requests
- [ ] Cursor pagination persisted on `SyncRun`, resumable mid-sync
- [ ] Rate limiting: throttle and retry plugins, backoff with full jitter, injected clock
- [ ] Generic webhook receiver, HMAC-SHA256 with `timingSafeEqual` and freshness window
- [ ] Idempotency: stable keys, upsert path, `WebhookDelivery` dedupe
- [ ] Dead-letter table plus replay endpoint
- [ ] Tests: replay is a no-op, backoff without real sleeps, bad signature rejected,
      stale timestamp rejected, interrupted sync resumes
- [ ] Verify: typecheck, lint, test

## Phase 3: scoring service

- [ ] FastAPI app, pydantic models generated from the shared contract
- [ ] Derivation rule table (signal attributes to WSJF components)
- [ ] WSJF core with deadline decay, as pure functions
- [ ] Explainability payload: contributions, deadline uplift, reasons
- [ ] Pairwise comparison endpoint
- [ ] pytest: every boundary case and property test listed in SPEC section 6
- [ ] Verify: `pytest` green, `ruff check` clean

## Phase 4: LLM layer and eval harness

- [ ] `defineTemplate` with zod-validated inputs, versioned and addressable
- [ ] Digest prompt v1, v2, v3 per the hypotheses in SPEC section 8
- [ ] Translate template with genuinely distinct audience framing
- [ ] SSE streaming for digest generation, section regeneration, translate
- [ ] Golden set: ~20 scenarios with expected properties
- [ ] Flesch-Kincaid implementation with entity masking, unit tested
- [ ] Jargon density with named term hits
- [ ] Faithfulness: deterministic grounding and claim-level tracing, reported separately
- [ ] Judge rubric checked in, judge runner
- [ ] `pnpm eval` comparison table, `pnpm eval --replay`, `pnpm eval --record`
- [ ] **Needs `ANTHROPIC_API_KEY`**: record real generations, write `CHANGELOG.md` with
      measured deltas including any regression
- [ ] Verify: typecheck, lint, test, `pnpm eval --replay`

## Phase 5: frontend

- [ ] Vite, Tailwind, design tokens, self-hosted fonts
- [ ] React Query setup, typed API client from shared schemas
- [ ] Triage board with expandable breakdowns and pairwise comparison
- [ ] Digest composer: stream, edit, regenerate one section, send
- [ ] Eval dashboard, deterministic and model-assisted metrics visually distinguished
- [ ] Translate drawer with source signal shown alongside
- [ ] Loading, error, and empty states for every async surface, with distinct copy for
      "no data" versus "no matches"
- [ ] Hand-rolled SVG charts
- [ ] Verify: typecheck, lint, test, and load the real app

## Phase 6: integration, infra, docs

- [ ] `DigestChannel` interface, Slack Block Kit transport, mock transport
- [ ] `docker compose up` brings up the whole stack with seeded data
- [ ] GitHub Actions CI: typecheck, lint, vitest, pytest, `eval --replay`, secret scan,
      work-term denylist grep, compose config validation
- [ ] README: architecture diagram, 60-second quickstart, why-these-tradeoffs
- [ ] ADR-001 SQLite over a database server
- [ ] ADR-002 separate Python service for scoring
- [ ] ADR-003 prompt versioning, and why the judge metric informs but does not gate
- [ ] Verify: full stack up from clean clone, CI green

---

## Standing constraints

- Self-contained by design. Seed data is an invented engineering org, and the stack runs
  with zero API keys and no external database server.
- No secrets committed. `.env` is gitignored, `.env.example` is complete and accurate.
- Conventional commits, small and focused. No AI or assistant branding in commits, PRs, or
  docs. No em dashes in committed prose.
- Typecheck, lint, and the full test suite must pass before any phase is reported done.
