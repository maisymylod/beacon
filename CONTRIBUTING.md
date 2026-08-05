# Contributing

## Workflow

1. Open an issue with context and acceptance criteria.
2. Branch from `main`: `type/short-description`, for example `fix/webhook-replay-window`.
3. Open a pull request linking the issue with `Closes #N`.
4. Merge once CI is green.

## Before opening a pull request

All four must pass. CI runs the same commands, so a failure here is a failure there.

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm format:check
```

## Commit and pull request style

- Conventional commits: `feat(api):`, `fix(shared):`, `chore:`, `docs:`.
- Small, focused commits. One logical concern per pull request.
- Explain the why in the body. The diff already shows the what.

## Conventions that are enforced

- **TypeScript strict, and `any` is a lint error.** Not a warning.
- **No bare `JSON.parse` on database columns.** Use `parseJsonColumn`, which runs a zod
  schema over the value. `JSON.parse` returns `any` and spreads an unchecked type from the
  least trustworthy point in the system.
- **No string-literal prompts in application code.** Prompts are versioned templates in
  `packages/prompts`, addressed by `(id, version)`.
- **No default configuration values for connections or credentials.** An unset
  `DATABASE_URL` is a startup failure, not a fallback.
- **Every async surface in the frontend needs loading, error, and empty states**, and
  "no data" and "no matches" are different states with different copy.

## Changing the database schema

```bash
pnpm db:migrate      # creates and applies a migration
pnpm db:generate     # regenerates the Prisma client
```

Commit the generated migration SQL. The generated client is gitignored and rebuilt on
install. Integration tests replay the committed migration SQL rather than pushing the
schema, so a migration that is valid as a schema but broken as SQL fails in the test run.

## Changing the shared contract

`packages/shared` is the authority for every wire type. After editing a schema that
crosses the TypeScript/Python boundary:

```bash
pnpm schema:export
```

Commit the regenerated JSON Schema. The Python service asserts its models against those
files, so skipping this makes the contract test fail with a confusing diff.

## Changing a prompt

Re-record the evaluation fixtures in the same change:

```bash
pnpm eval --record    # needs ANTHROPIC_API_KEY
```

CI replays recordings rather than calling the model. A prompt edited without re-recording
produces a green run that validated the old output.

Add an entry to `packages/prompts/CHANGELOG.md` with what changed, the hypothesis, and
what the numbers did, including regressions. A revision that made something worse is more
useful recorded than quietly dropped.
