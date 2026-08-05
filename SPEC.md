# Beacon: technical specification

Status: approved. Implementation is underway and tracked in [TODO.md](TODO.md); this
document remains the reference for what is being built. Where the implementation has
deliberately diverged, the divergence is noted inline.

## 1. Problem

Engineering teams emit signal faster than anyone can triage it. GitHub issues, pull
requests, review requests, error events, and support tickets all arrive on separate
surfaces with separate notions of urgency. Two failures follow.

**The wrong things get worked on first.** Ordering is done by whoever shouts loudest, or
by recency, which is not the same as importance. Deadlines are invisible until they are
missed.

**Non-technical stakeholders cannot see what is happening.** Founders, sales, customer
success, and executives either get a raw firehose they cannot read, or they get nothing
until an engineer stops working to translate by hand.

Beacon addresses both.

### Users

| User                        | Needs                                                                                            | Surface      |
| --------------------------- | ------------------------------------------------------------------------------------------------ | ------------ |
| Tech lead / EM              | A defensible ordering of work, and the ability to explain that ordering to someone who disagrees | Triage board |
| Individual contributor      | To know what to pick up next, and why it beat the alternative                                    | Triage board |
| Founder / exec / sales / CS | A weekly readable account of what shipped, what broke, and what needs a decision                 | Digest       |
| Anyone                      | To take one technical item and understand it in their own terms                                  | Translate    |

### The core claim

An unexplainable priority score is worthless, because the first time someone disagrees
with the ordering the score gets ignored forever. Every number Beacon produces carries its
own derivation. The same principle drives the digest: a plain-English summary nobody can
verify is a liability, so faithfulness is measured rather than assumed.

## 2. Non-goals

Stated explicitly so scope does not drift.

- **Not an issue tracker.** Beacon reads from systems of record. It never writes back.
- **No auth or multi-tenancy.** Single-team, single-workspace. Adding auth would be
  ordinary work that demonstrates nothing this project does not already demonstrate.
- **No real-time collaboration.** The digest composer is single-editor.
- **No Kubernetes, no service mesh, no queue broker.** Three deployable units.
- **No mobile app.**
- **Not a general-purpose LLM chat surface.** Translate is scoped to explaining one
  ingested signal to one named audience.

## 3. Architecture

```
                     +---------------------------+
                     |  apps/web                 |
                     |  React 18 + Vite + TW     |
                     |  triage | composer | eval |
                     +-------------+-------------+
                                   | REST + SSE
                     +-------------v-------------+
   GitHub  --pull-->  |  apps/api                 |
   Webhook --push-->  |  Fastify + Prisma         | --> Anthropic API
   Mock    --seed-->  |  ingest | digest | serve  | --> Slack (or mock transport)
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

`packages/shared` holds every wire type as a zod schema. TypeScript types are inferred
from it, and the same schemas are exported to JSON Schema and consumed by the Python
service as pydantic models, so the two languages cannot drift apart without a build
failure.

**Why the Python service exists at all.** The readability and faithfulness work is text
analysis with a natural home in Python, and keeping the scoring math as pure, dependency
free functions makes it exhaustively testable in isolation. The cost is a network hop and
a contract to maintain. That tradeoff is argued in ADR-002.

### Storage

SQLite, single file, no server process. This is a deliberate constraint, argued fully in
ADR-001. Consequences designed around rather than hidden:

- No native enums. Enum-like columns are `TEXT`, and the authority is a zod union in
  `packages/shared` validated at every boundary. The database is not the type system.
- No array columns. List fields are JSON `TEXT`, always read through a zod parse, never a
  bare `JSON.parse`.
- No case-insensitive collation. Search uses an explicit `titleLower` shadow column.
- Single writer. WAL mode is on, all writes go through the API process, and ingest runs in
  batched transactions. This is a real ceiling and is documented as one.

## 4. Data model

Prisma schema, SQLite provider. Timestamps are stored UTC.

### Signal

The normalized unit. Everything ingested becomes one of these.

| Field             | Type           | Notes                                                                              |
| ----------------- | -------------- | ---------------------------------------------------------------------------------- |
| `id`              | String, cuid   |                                                                                    |
| `source`          | String         | `github` \| `webhook` \| `mock`                                                    |
| `sourceId`        | String         | Identifier in the origin system                                                    |
| `idempotencyKey`  | String, unique | See section 5                                                                      |
| `kind`            | String         | `issue` \| `pull_request` \| `review_request` \| `error_event` \| `support_ticket` |
| `title`           | String         |                                                                                    |
| `titleLower`      | String         | Shadow column for search                                                           |
| `body`            | String?        |                                                                                    |
| `url`             | String?        |                                                                                    |
| `state`           | String         | `open` \| `closed`                                                                 |
| `author`          | String?        |                                                                                    |
| `project`         | String?        | Repo or service name                                                               |
| `labelsJson`      | String         | JSON array                                                                         |
| `severity`        | String?        | `critical` \| `high` \| `medium` \| `low`                                          |
| `diffSize`        | Int?           | Lines changed where the source exposes it. Feeds the effort heuristic              |
| `dueAt`           | DateTime?      | Drives deadline decay                                                              |
| `sourceCreatedAt` | DateTime       |                                                                                    |
| `sourceUpdatedAt` | DateTime       |                                                                                    |
| `ingestedAt`      | DateTime       |                                                                                    |
| `rawJson`         | String         | Original payload, retained for replay                                              |

Unique on `(source, sourceId)` and on `idempotencyKey`. Indexed on `dueAt`, `state`,
`ingestedAt`, `titleLower`.

### SignalEstimate

Manual overrides of derived scoring inputs. Separate from `Signal` so that a re-sync never
clobbers human judgment.

`signalId` (unique), `businessValue?`, `timeCriticality?`, `riskReduction?`, `effort?`,
`note?`, `updatedAt`. Any null field falls back to the derived value.

### Score

A scoring snapshot, retained so ordering changes are auditable.

`signalId`, `businessValue`, `timeCriticality`, `riskReduction`, `effort`, `costOfDelay`,
`wsjfBase`, `deadlineMultiplier`, `total`, `breakdownJson`, `inputSource`
(`derived` \| `override` \| `mixed`), `engineVersion`, `scoredAt`.

### SyncRun

`source`, `startedAt`, `finishedAt?`, `status` (`running` \| `succeeded` \| `failed` \|
`partial`), `cursor?`, `itemsSeen`, `itemsIngested`, `itemsSkipped`, `error?`.

The persisted `cursor` is what makes an interrupted sync resumable rather than restarted.

### WebhookDelivery

`deliveryId` (unique), `source`, `receivedAt`, `signatureValid`, `outcome`. Existence of a
row is what makes redelivery a no-op.

### DeadLetter

`source`, `stage` (`verify` \| `normalize` \| `persist` \| `score`), `payloadJson`,
`error`, `attempts`, `lastAttemptAt`, `resolvedAt?`. Replayable through the admin API.

### Digest, DigestSection, Delivery

`Digest`: `periodStart`, `periodEnd`, `promptVersion`, `model`, `status`
(`draft` \| `sent`), `createdAt`.

`DigestSection`: `digestId`, `key`, `heading`, `body`, `order`, `signalIdsJson`,
`editedByHuman`. Sections are rows, not one blob, so regenerating a single section is a
real operation rather than a string splice, and a human edit survives regeneration of its
neighbours.

`Delivery`: `digestId`, `channel`, `status`, `attempts`, `responseJson`, `sentAt?`.

### EvalRun, EvalCase

`EvalRun`: `promptVersion`, `model`, `mode` (`live` \| `replay`), `startedAt`,
`summaryJson`.

`EvalCase`: `evalRunId`, `scenarioId`, `fkGrade`, `jargonDensity`, `jargonHitsJson`,
`faithfulnessDeterministic`, `faithfulnessClaims`, `judgeTone?`, `judgeUsefulness?`,
`passed`, `outputJson`.

## 5. Ingestion

### Adapter interface

```ts
export type SignalSource = {
  readonly id: string
  readonly mode: 'pull' | 'push'

  // pull sources
  fetchPage?(cursor: string | null, ctx: SyncContext): Promise<Page<RawSignal>>

  // push sources
  verify?(req: IncomingRequest): VerificationResult

  idempotencyKey(raw: RawSignal): string
  normalize(raw: RawSignal): NormalizedSignal
}

export type Page<T> = { items: T[]; nextCursor: string | null }
export type VerificationResult =
  | { ok: true; deliveryId: string }
  | { ok: false; reason: 'bad_signature' | 'stale_timestamp' | 'malformed' }
```

Three adapters ship:

- **GitHub** (pull, real, via Octokit): issues, pull requests, and review requests.
- **Webhook** (push): generic error events from any emitter.
- **Mock** (seed): deterministic fixture data so the entire product runs with zero API
  keys. This is what `docker compose up` uses by default.

A fourth adapter is a file in `apps/api/src/sources/` plus one registry line.

### The unglamorous parts

These are specified rather than gestured at, because they are where integration work
actually lives.

**Pagination.** Cursor-based. The cursor is persisted on `SyncRun` after each page, so a
sync killed midway resumes from the last committed page instead of restarting from zero or
double-ingesting.

**Rate limits.** Octokit throttling and retry plugins, honoring `x-ratelimit-remaining`,
`x-ratelimit-reset`, and `Retry-After`. Backoff is exponential with full jitter, capped,
with a maximum attempt count after which the item is dead-lettered rather than retried
forever. The clock is injected, so backoff is unit-tested without real sleeps.

**Signature verification.** HMAC-SHA256 compared with `crypto.timingSafeEqual`, never
`===`. A timestamp freshness window (default 300s) rejects captured payloads replayed
later. GitHub uses `x-hub-signature-256`; the generic receiver uses `x-beacon-signature`
plus `x-beacon-timestamp`. An unsigned request in production configuration is rejected,
not warned about.

**Idempotency.** `idempotencyKey` is derived per adapter from stable origin fields, never
from ingest time. Persistence is an upsert keyed on it. Push sources additionally record
`WebhookDelivery.deliveryId`. Replaying an identical payload is provably a no-op, and
there is a test that asserts row counts are unchanged.

**Dead letters.** Any failure at verify, normalize, persist, or score writes a
`DeadLetter` row carrying the original payload and the error. Nothing is silently dropped.
`POST /admin/dead-letters/:id/replay` re-runs the pipeline for that payload, and the
frontend surfaces the queue depth so a failing integration is visible rather than quiet.

## 6. Scoring engine

### Deriving the inputs

GitHub does not hand out WSJF components, so Beacon derives them from signal attributes
using a deterministic, checked-in rule table. Derivation is transparent and testable, and
any component can be overridden by a human through `SignalEstimate`.

All components are clamped to `0..10`.

| Component         | Derivation                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `businessValue`   | Base by kind (`error_event` 6, `support_ticket` 5, `pull_request` 4, `review_request` 4, `issue` 3), plus label boosts (`customer-impact` +3, `revenue` +3, `security` +2)           |
| `timeCriticality` | Severity mapping (`critical` 10, `high` 7, `medium` 4, `low` 2, none 3), plus staleness escalation for `review_request` (a blocked teammate compounds), plus +2 if a due date is set |
| `riskReduction`   | `security` +5, `regression` or `flaky` +3, `data-loss` +5, `tech-debt` +1, default 1                                                                                                 |
| `effort`          | `size/S` 1, `size/M` 3, `size/L` 5, `size/XL` 8; otherwise inferred from PR diff size buckets where available, else default 3                                                        |

The rule table lives in one module and every row is covered by a test. `inputSource` on
`Score` records whether a given score used derived values, human overrides, or a mix, so
the UI can show that a human moved something.

### Formula

```
costOfDelay        = businessValue + timeCriticality + riskReduction      # 0..30
effortSafe         = max(effort, 0.5)                                     # zero-effort guard
wsjfBase           = costOfDelay / effortSafe                             # 0..60

deadlineMultiplier:
    dueAt is null         ->  1.0
    d days remaining      ->  1 + (K - 1) * exp(-d / tau)     tau = 5.0, K = 3.0
    overdue by n days     ->  K + min(n / 7, 1.0)             so 3.0 .. 4.0

total              = wsjfBase * deadlineMultiplier                        # 0..240
```

The decay is exponential rather than linear because urgency does not rise steadily as a
deadline approaches, it accelerates. `tau = 5` means a two-week-out deadline barely
registers (1.06x) while a two-day-out deadline is substantial (2.34x). Overdue items
saturate at 4.0 rather than growing without bound, so one forgotten item from last quarter
cannot permanently own the top of the queue.

Ties break on `sourceCreatedAt` ascending, then `id`, so ordering is stable across runs.

### Worked examples

| Signal                     | bv  | tc  | rr  | effort | due            | CoD | base | mult | total     |
| -------------------------- | --- | --- | --- | ------ | -------------- | --- | ---- | ---- | --------- |
| A: checkout errors spiking | 8   | 9   | 5   | 3      | in 2 days      | 22  | 7.33 | 2.34 | **17.16** |
| B: refactor auth module    | 9   | 4   | 6   | 2      | none           | 19  | 9.50 | 1.00 | **9.50**  |
| C: stale migration cleanup | 5   | 5   | 2   | 4      | 3 days overdue | 12  | 3.00 | 3.43 | **10.29** |

This is the explanation the UI must be able to render: B has the strongest raw WSJF base
(9.50, the best value-to-effort ratio of the three) yet ranks last, because it carries no
deadline. A wins on a 2.34x deadline multiplier. C, with the weakest base by far, still
outranks B purely on being overdue. Someone who disagrees with that ordering can see
exactly which term to argue with.

### Explainability payload

Every scored item returns:

```jsonc
{
  "total": 17.16,
  "rank": 1,
  "components": { "businessValue": 8, "timeCriticality": 9, "riskReduction": 5, "effort": 3 },
  "derived": { "costOfDelay": 22, "wsjfBase": 7.33, "deadlineMultiplier": 2.34, "daysUntilDue": 2 },
  "contributions": [
    { "label": "Time criticality", "value": 9, "sharePct": 40.9 },
    { "label": "Business value", "value": 8, "sharePct": 36.4 },
    { "label": "Risk reduction", "value": 5, "sharePct": 22.7 },
  ],
  "deadlineUplift": 9.83,
  "inputSource": "derived",
  "reasons": [
    "Due in 2 days, multiplying the base score by 2.34x",
    "Time criticality is the largest single contributor at 41% of cost of delay",
    "Effort of 3 divides the cost of delay, so a cheaper fix would rank higher still",
  ],
}
```

`GET /queue/compare?a=&b=` returns per-component deltas plus the single largest
differentiator, which is what powers "why does this outrank that" in the UI.

### Test plan (pytest)

Boundary and property cases, all in `services/scoring/tests/`:

- No deadline, multiplier is exactly 1.0
- Due today (`d = 0`), multiplier is exactly 3.0
- Overdue by 1 day, 7 days, 700 days, clamp holds at 4.0
- Zero effort does not divide by zero, and resolves to the 0.5 floor
- All components zero, total is 0 and does not produce NaN
- All components maximum, total is the documented 240 ceiling
- Tie-break determinism across shuffled input orderings
- Property: raising any cost-of-delay component never lowers the total
- Property: raising effort never raises the total
- Property: moving a due date closer never lowers the total
- Every row of the derivation rule table

## 7. API surface

Fastify, JSON, all request and response bodies validated against `packages/shared` zod
schemas. Errors follow RFC 7807 problem details.

| Method | Route                                   | Purpose                                                    |
| ------ | --------------------------------------- | ---------------------------------------------------------- |
| GET    | `/health`                               | Liveness, plus scoring-service reachability                |
| GET    | `/signals`                              | Filter by `state`, `source`, `kind`, `q`; cursor paginated |
| GET    | `/signals/:id`                          | Single signal with its latest score                        |
| PATCH  | `/signals/:id/estimates`                | Human override of scoring inputs                           |
| GET    | `/queue`                                | Ranked queue with full score breakdowns                    |
| GET    | `/queue/compare`                        | Pairwise explanation, `?a=&b=`                             |
| POST   | `/sync/:source`                         | Trigger a pull sync, returns a `SyncRun`                   |
| GET    | `/sync/runs`                            | Sync history, for surfacing failures                       |
| POST   | `/webhooks/:source`                     | Push ingest, signature verified                            |
| GET    | `/admin/dead-letters`                   | Failed items with their errors                             |
| POST   | `/admin/dead-letters/:id/replay`        | Re-run the pipeline for one payload                        |
| POST   | `/digests`                              | Create a digest for a period                               |
| GET    | `/digests`                              | List                                                       |
| GET    | `/digests/:id`                          | Single digest with sections                                |
| GET    | `/digests/:id/stream`                   | SSE, streams generation                                    |
| PATCH  | `/digests/:id/sections/:key`            | Human edit of one section                                  |
| POST   | `/digests/:id/sections/:key/regenerate` | SSE, regenerates one section                               |
| POST   | `/digests/:id/send`                     | Deliver to a channel                                       |
| POST   | `/translate`                            | SSE, explains one signal for one audience                  |
| GET    | `/evals`                                | Eval run history                                           |
| GET    | `/evals/:id`                            | Single run with per-scenario cases                         |

### SSE contract

One contract for all three streaming endpoints. Events are named, never bare data frames.

```
event: start     data: { "id": "...", "promptVersion": "v3" }
event: token     data: { "sectionKey": "what_broke", "text": "..." }
event: section   data: { "sectionKey": "what_broke", "heading": "...", "body": "..." }
event: done      data: { "id": "...", "usage": { "inputTokens": n, "outputTokens": n } }
event: error     data: { "code": "...", "message": "..." }
```

Clients must treat `error` as terminal. The server always emits either `done` or `error`,
never neither, including on upstream timeout.

## 8. LLM layer

Model defaults: `claude-sonnet-5` for generation, `claude-opus-5` for the judge. Both
configurable by environment variable.

### Prompt templates

Prompts live in `packages/prompts` as typed, versioned modules. Never inline string
literals in application code, enforced by an ESLint rule that fails the build on long
string literals inside `apps/`.

```ts
export const digestV3 = defineTemplate({
  id: 'digest',
  version: 'v3',
  inputSchema: DigestInputSchema,          // zod, so a malformed render fails loudly
  render(input): { system: string; user: string } { ... },
})
```

Every template is addressable by `(id, version)`, and the version used is recorded on
every `Digest` and `EvalRun`. A digest in the database can always be traced to the exact
prompt that produced it.

### Translate

`POST /translate` takes a `signalId` and an audience (`ceo` \| `sales` \| `support`) and
streams a plain-language explanation. The audience is not cosmetic: each maps to a
distinct concern (`ceo` to business consequence and cost, `sales` to what is safe to
promise a customer and when, `support` to what to tell someone who is asking today), and
the template renders different framing and a different worked example per audience.

### Prompt iteration plan

The three versions ship with hypotheses stated up front. Real measured deltas go into
`packages/prompts/CHANGELOG.md` after the live run, including regressions.

- **v1, baseline.** A direct instruction to summarize the week's signals for a
  non-technical audience. Expected weaknesses: overlong, jargon leaks through untranslated,
  and the model invents connective narrative that no signal supports.
- **v2, structure and constraints.** Fixed sections (What shipped, What broke, What needs
  a decision, What is at risk), an explicit reading-level target, a banned-term list, and
  signals passed as structured JSON with ids rather than as prose. Hypothesis: structure
  fixes length and jargon, but fabrication persists because nothing forces grounding.
- **v3, grounding and audience.** Each bullet must cite the signal ids supporting it
  (stripped before display, checked by the harness), a few-shot pair contrasting a good and
  a bad bullet, an explicit instruction to omit a section entirely when the evidence is
  thin rather than padding it, and sentence-length guidance to pull the grade level down.
  Hypothesis: faithfulness rises sharply, readability improves modestly, and there is a
  real risk that forced citation makes the tone stilted, which the judge should catch.

That last sentence matters. If v3 regresses on tone, the CHANGELOG records the regression
rather than quietly reporting only the metrics that improved.

## 9. Eval harness

`pnpm eval` runs the full suite and prints a comparison table across prompt versions.
`pnpm eval --replay` runs from recorded fixtures with no API key, which is what CI uses.

### Golden set

Roughly 20 fixture scenarios, each with expected properties, chosen to cover the cases
where digests usually fail:

quiet week; incident-heavy week; single overdue item; everything overdue; empty week (must
produce an honest "nothing significant happened" rather than inventing filler);
single-source week; one enormous PR; many tiny PRs; a security issue; conflicting signals
(a fix and a regression for the same service); a week with no closed items; long-title
noise; unicode and emoji in titles; a signal with no body; duplicate reports of one
incident; deadline clustered on one day; mixed severity spread; a week dominated by review
requests; brand-new project with three signals total; a week where the top item is
overridden by a human.

### Metrics

All computed in `services/scoring`, called by the harness.

**1. Flesch-Kincaid grade level**, target `<= 9`.

Hand-rolled and unit-tested rather than pulling a dependency, so the implementation is
inspectable. Entity tokens (project names, service names, signal ids, URLs) are masked to a
single-syllable placeholder before scoring, because otherwise a digest is penalized for
naming the thing it is required to name. The masking rule is documented next to the
implementation and the mask list is part of the test fixtures.

**2. Jargon density**, target `<= 3%` of tokens.

Measured against a checked-in technical term list at `packages/prompts/data/jargon.txt`.
The report names which terms fired and how often, because "4.1%" is not actionable but
"idempotent x3, backpressure x2" is.

**3. Faithfulness**, reported as two separate numbers that are never blended.

- _Deterministic grounding._ Every number, date, signal id, and entity name appearing in
  the digest must appear in the source signal set. Exact string and numeric matching, no
  model involved, so it cannot itself hallucinate. This catches the most damaging failure
  mode, which is confidently wrong specifics.
- _Claim-level tracing._ The digest is decomposed into atomic claims, and each claim is
  traced to a supporting signal id and marked `supported`, `partial`, or `unsupported`.
  This uses a model, and is labelled as model-assisted everywhere it is reported.

Presenting these as one score would hide which one moved. They stay separate in the
database, the report table, and the dashboard.

**4. LLM-as-judge**, tone and usefulness, 1 to 5 each.

Rubric checked in at `packages/prompts/rubric/judge.md` with explicit anchors per score
point. The judge is reported but does **not** gate CI. A model-scored metric with run to
run variance is not a sound merge gate, and pretending otherwise would produce flaky builds
that get disabled within a month. Deterministic metrics gate; judged metrics inform. This
is argued in ADR-003.

### Determinism in CI

Live generations are recorded to `packages/prompts/fixtures/generations/<version>/<scenario>.json`.
CI replays those recordings, so the eval suite runs with no API key and no variance. The
recordings are regenerated deliberately, by a human running `pnpm eval --record`, never
automatically. A CI run therefore proves the harness and the deterministic metrics are
correct. It does not re-prove the model's behaviour, and the README says so plainly.

## 10. Frontend

React 18, TypeScript strict, `@typescript-eslint/no-explicit-any` as an error. React Query
for all server state. No state library beyond it.

### Surfaces

**Triage board.** The ranked queue. Each row shows title, source, kind, due state, and
total. Expanding a row reveals the component breakdown as proportional bars, the derived
values, the deadline multiplier, and the `reasons` list. Selecting two rows produces the
pairwise comparison. Human-overridden inputs are visibly marked as such.

**Digest composer.** Period selector, streamed generation, per-section inline editing,
per-section regeneration, and send. Edited sections are marked so regenerating a neighbour
does not silently discard the edit.

**Eval dashboard.** Readability, jargon, both faithfulness measures, and judge scores
across prompt versions. Deterministic and model-assisted metrics are visually distinguished
rather than sitting in one undifferentiated grid.

**Translate drawer.** Opens from any signal. Audience selector, streamed output, with the
source signal visible alongside so the reader can check the translation against the thing
being translated.

### Async states

Every async surface specifies loading, error, and empty. Empty states carry the reason and
the next action, not a shrug:

- Triage board, no signals: "No signals yet. Run `pnpm seed` for sample data, or connect a
  source in settings." with both actions as buttons.
- Triage board, filtered to nothing: "No signals match these filters." with a clear-filters
  action, distinct from having no data at all. These are different states and get different
  copy.
- Digest list, none: "No digests yet. Generate one for last week." with the period
  pre-filled.
- Eval dashboard, no runs: "No eval runs recorded. Run `pnpm eval` to compare prompt
  versions." plus a link to the CHANGELOG explaining what is being compared.
- Dead letters, none: a positive confirmation that all syncs are healthy, with the last
  sync time, rather than blank space.

Errors are actionable and distinguish retryable from not. A failed digest generation offers
retry; a 422 from a malformed period does not.

### Design

Beacon as lighthouse: a dark, calm field with one warm signal colour that means urgency and
nothing else.

- **Palette.** Deep slate and ink base, a restrained cool neutral ramp for structure, and a
  single warm amber accent reserved exclusively for priority, deadlines, and alerts. When
  the accent appears, it means something. Severity uses a constrained ramp within that
  language rather than introducing a competing rainbow.
- **Type.** A serif for headings paired with a tight grotesque for UI and tabular numerics,
  self-hosted through fontsource so no request leaves the page. Numerics are tabular-figure
  everywhere scores are compared, so columns of numbers align.
- **Charts** are hand-rolled inline SVG. A charting library would impose its own visual
  language on a small number of purpose-built views, and this way the eval dashboard matches
  the rest of the product.

Explicitly not the palette of any other project.

## 11. Configuration

Every variable in `.env.example`, accurate, with no secret ever committed. Config is parsed
and validated by zod at boot, and the process refuses to start on an invalid config rather
than failing later at the first request.

```ini
DATABASE_URL="file:./beacon.db"     # SQLite file. No server, no port.
API_PORT=8787
WEB_PORT=5173
SCORING_URL="http://localhost:8000"

SIGNAL_SOURCES="mock"               # comma list: mock,github,webhook

ANTHROPIC_API_KEY=""                # personal key; required only for live generation
ANTHROPIC_MODEL="claude-sonnet-5"
ANTHROPIC_JUDGE_MODEL="claude-opus-5"

GITHUB_TOKEN=""                     # optional; mock source needs nothing
GITHUB_REPOS=""                     # comma list, owner/repo

WEBHOOK_SECRET=""                   # HMAC secret for the generic receiver
WEBHOOK_TOLERANCE_SECONDS=300

SLACK_TRANSPORT="mock"              # mock | real
SLACK_BOT_TOKEN=""
SLACK_CHANNEL_ID=""
```

`DATABASE_URL` has no ambient fallback and no default connection string. If it is unset the
process exits with a clear message rather than resolving to anything on the host.

## 12. Delivery

One outbound interface, so a second channel is a small file rather than a refactor.

```ts
export type DigestChannel = {
  readonly id: string
  send(digest: RenderedDigest): Promise<DeliveryResult>
}
```

`SlackChannel` uses the real Web API with Block Kit. `MockChannel` writes the rendered
payload to disk and records a `Delivery` row, so the full send path is exercised end to end
with no token. Transport is selected by `SLACK_TRANSPORT`. Adding email or Teams is an
implementation of this interface plus one registry line.

## 13. Open questions for review

1. **Golden set size.** 20 scenarios against 3 prompt versions is 60 live generations per
   full recording pass, plus judge calls. That is a few dollars, not a problem, but it is
   worth confirming you want the full matrix recorded rather than a subset.
2. **Derivation rules.** The table in section 6 encodes opinions (an error event is worth
   more than an issue by default). These are defensible but arguable, and they are the kind
   of thing a reviewer might want tuned to their own team's reality.
3. **Overdue saturation at 4.0.** This is a judgment call. It prevents an ancient forgotten
   item from permanently owning the top slot, at the cost of not distinguishing 8 days
   overdue from 80. I think that is correct, since something 80 days overdue is arguably not
   a real deadline, but it is worth flagging.

---

Once this is approved, implementation proceeds in the six phases in `TODO.md`, each landing
as its own reviewable pull request.
