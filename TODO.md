# Beacon: task list

Running list, updated as work proceeds. Each phase lands as one reviewable pull request
with small conventional commits inside it.

Legend: `[ ]` todo, `[~]` in progress, `[x]` done, `[!]` blocked

---

## Phase 0: specification

- [x] Settle open decisions with review (storage, repo visibility, Python version, LLM key)
- [x] Write `SPEC.md`
- [x] Write `TODO.md`
- [x] `SPEC.md` reviewed and approved

Open questions from SPEC section 13 are still unanswered and are not blocking: golden set
size, derivation rule opinions, overdue saturation cap. They come due in Phase 3 and 4.

---

## Phase 1: scaffold, contracts, storage

- [x] pnpm workspace, `tsconfig.base.json`, shared eslint and prettier config
- [x] `packages/shared`: zod schemas for every wire type, inferred TS types
- [x] JSON Schema export from zod (the Python side consumes it in Phase 3)
- [x] Prisma schema (SQLite) covering every entity in SPEC section 4
- [x] WAL mode enabled, initial migration
- [x] Seed script: invented engineering org, deterministic fixture signals
- [x] `.env.example` complete, config parsed and validated by zod at boot
- [x] Verify: `pnpm typecheck`, `pnpm lint`, `pnpm test` all clean (57 tests)

Decisions taken during the phase:

- TypeScript pinned to **6.0.3**, not the 7.x on npm `latest`. TypeScript 7 is the native
  port and typescript-eslint peers at `<6.1.0`, so 7.x would leave the repo unable to lint.
  TypeScript 6 also stopped auto-including `@types`, so `types` is now explicit.
- `diffSize` added to `Signal` as a first-class normalized field rather than something the
  scoring service digs out of `rawJson` later.
- `DATABASE_URL` is validated to be a `file:` URL, so pointing Beacon at a database server
  is a startup failure rather than a silent connection.

## Audit remediation (2026-08-05)

A full audit after phase 1 found five defects and eight gaps. All fixed.

Defects:

- [x] The `.env` search walked to the filesystem root and could load an unrelated `.env`
      from a parent directory. Now bounded to the repository root.
- [x] Blank environment variables were rejected instead of falling back to defaults, with
      a message that pointed at the wrong problem.
- [x] `SIGNAL_SOURCES` had no default, so a checkout with no `.env` could not start despite
      `.env.example` promising otherwise.
- [x] ADR-001 and ADR-003 were cited by shipped code, including a runtime error message,
      but did not exist.
- [x] The seed's main-module check would silently no-op under a path containing a space or
      a non-ASCII character.

Gaps closed: README, LICENSE, CONTRIBUTING, CI, stale `SPEC.md` status, `engines` admitting
Node versions Prisma rejects, two dead exports, and a per-row query in the seed.

## Phase 2: ingestion

- [x] `SignalSource` interface and adapter registry
- [x] Mock adapter (seeded, zero keys, default for compose)
- [x] GitHub adapter via Octokit: issues, PRs, review requests
- [x] Cursor pagination persisted on `SyncRun`, resumable mid-sync
- [x] Rate limiting: throttle and retry plugins, backoff with full jitter, injected clock
- [x] Generic webhook receiver, HMAC-SHA256 with `timingSafeEqual` and freshness window
- [x] Idempotency: stable keys, upsert path, `WebhookDelivery` dedupe
- [x] Dead-letter table plus replay endpoint
- [x] Fastify app: health, signals, estimates, sync, webhooks, dead-letter admin
- [x] Tests: replay is a no-op, backoff without real sleeps, bad signature rejected,
      stale timestamp rejected, interrupted sync resumes
- [x] Verify: typecheck, lint, test (160 tests), plus a live smoke test of the running server

Notes:

- `diffSize` is left null by the GitHub adapter. The list endpoints omit additions and
  deletions, so filling it would cost one extra request per pull request, and the effort
  heuristic prefers explicit `size/*` labels anyway.
- The raw request body is retained for signature verification. Verifying against a
  re-serialised body rejects valid requests whenever the sender's key order differs.

## Phase 3: scoring service

- [x] FastAPI app, pydantic models asserted against the shared contract
- [x] Derivation rule table (signal attributes to WSJF components)
- [x] WSJF core with deadline decay, as pure functions
- [x] Explainability payload: contributions, deadline uplift, reasons
- [x] Pairwise comparison endpoint
- [x] `/queue` and `/queue/compare` on the API, wired to the engine
- [x] pytest: every boundary case and property test listed in SPEC section 6
- [x] Verify: 113 pytest green, `ruff` clean, 172 vitest green, live end-to-end run

Notes:

- **Python is pinned to 3.14, not 3.13.** This machine's Homebrew 3.13 returns an empty
  `platform.mac_ver()`, which breaks pip's vendored truststore so it cannot install
  anything at all. 3.14 works, so pinning it keeps local, Docker and CI identical, which
  was the actual goal behind naming a version.
- Scoring happens on read, not on ingest. The deadline term is a function of the current
  time, so a score computed at ingest is wrong by the next morning.

## Phase 4: LLM layer and eval harness

- [x] `defineTemplate` with zod-validated inputs, versioned and addressable
- [x] Digest prompt v1, v2, v3 per the hypotheses in SPEC section 8
- [x] Translate template with genuinely distinct audience framing
- [x] SSE streaming for digest generation, section regeneration, translate
- [x] Golden set: 20 scenarios with expected properties
- [x] Flesch-Kincaid implementation with entity masking, unit tested
- [x] Jargon density with named term hits
- [x] Faithfulness: deterministic grounding reported separately from claim-level
- [x] Judge rubric checked in, judge runner
- [x] `pnpm eval` comparison table, replay by default, `--record` and `--judge`
- [x] `CHANGELOG.md` with the three hypotheses, written before any run
- [!] **Blocked on `ANTHROPIC_API_KEY`**: record real generations and fill in the
  CHANGELOG numbers. Everything else is built and tested; one
  `pnpm eval --record` run produces the fixtures the table is computed from.
  The cells are deliberately left empty rather than filled with plausible
  numbers, since inventing them would fabricate the one artifact the document
  exists to provide.
- [x] Verify: typecheck, lint, 195 vitest, 148 pytest

Note on CI: the eval job is wired up but warns and passes while no recordings
exist. It starts gating the moment the fixtures land.

## Phase 5: frontend

- [x] Vite, Tailwind 4, design tokens, self-hosted fonts (no CDN requests)
- [x] React Query setup, typed API client parsing against the shared schemas
- [x] Triage board with expandable breakdowns and pairwise comparison
- [x] Digest composer: stream, edit, regenerate one section
- [x] Eval dashboard, deterministic and model-assisted metrics visually separated
- [x] Translate drawer with the source signal shown alongside the explanation
- [x] Loading, error, and empty states for every async surface, with distinct copy for
      "no data" versus "no matches"
- [x] Verify: typecheck, lint, production build, and the real app loaded in a browser

Notes:

- React pinned to 18 per the brief. React 19 is current; 18.3.1 is installed with
  matching types.
- The eval dashboard renders tables rather than charts. With three prompt versions and
  four metrics a table is the honest form; a line chart across three x-positions would be
  decoration. Charts become worth it once there are enough runs to show a trend, and the
  hand-rolled SVG plan stands for that point.
- `retry: false` on React Query. A failed request gets its own retry affordance rather
  than three silent retries that delay the error and hide that anything went wrong.

## Phase 6: integration, infra, docs

- [x] `DigestChannel` interface, Slack Block Kit transport, mock transport
- [x] `docker compose up` brings up the whole stack with seeded data
- [x] GitHub Actions CI: typecheck, lint, format, vitest, contract drift, migrations,
      secret scan (pulled forward from the audit, since every phase until now was
      merging unverified)
- [x] Extend CI as the phases land: `pytest`, `eval --replay`, compose build
- [x] README: architecture diagram, quickstart, why-these-tradeoffs
- [x] Makefile: `make check` runs exactly what CI runs
- [x] ADR-001 SQLite over a database server
- [x] ADR-002 separate Python service for scoring
- [x] ADR-003 prompt versioning, and why the judge metric informs but does not gate
- [x] LICENSE and CONTRIBUTING
- [x] Verify: `docker compose up` from a clean state, all three containers healthy, the
      seeded board served through nginx at :8080, SPA deep links resolving, CI green

Notes from phase 6:

- The compose stack has no database container, because there is no database server. That
  is ADR-001 showing up in the infrastructure.
- Building the images caught three failures a `docker compose config` check never would:
  the API image copies no web app but the root `tsc -b` referenced it, `--ignore-scripts`
  skipped better-sqlite3's native binding, and the compiled entry point was at a different
  path than the CMD assumed. CI now builds the images for that reason.
- Prisma 7 carries an optional React peer that drags React 19 types into the graph and
  collides with the pinned React 18. `pnpm.overrides` pins both `@types/react` and
  `@types/react-dom`.

The work-term denylist grep originally planned for CI is **dropped by design**. On a public
repository, that file would enumerate the very terms it exists to exclude.

---

## Standing constraints

- Self-contained by design. Seed data is an invented engineering org, and the stack runs
  with zero API keys and no external database server.
- No secrets committed. `.env` is gitignored, `.env.example` is complete and accurate.
- Conventional commits, small and focused. No AI or assistant branding in commits, PRs, or
  docs. No em dashes in committed prose.
- Typecheck, lint, and the full test suite must pass before any phase is reported done.
