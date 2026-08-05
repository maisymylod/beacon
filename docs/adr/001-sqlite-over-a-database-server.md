# ADR-001: SQLite over a database server

Status: accepted
Date: 2026-08-05

## Context

Beacon needs durable storage for signals, scores, digests, and evaluation runs. The
obvious default for a project shaped like this is Postgres, and the original outline
allowed for Postgres in production with SQLite as a convenience for local development.

That dual-provider arrangement is worse than either option alone. Prisma bakes the
provider into `schema.prisma`, so supporting both means either two schema files that
drift apart, or writing to the intersection of the two feature sets and losing the
Postgres capabilities that motivated using it. Testing against one and shipping the
other is how a subtle behavioural difference reaches production undetected.

So the real choice is a single provider, and the question is which.

What the workload actually demands is modest. The data is small: one team's signals for
a rolling window, thousands of rows rather than millions. Writes are batched and
infrequent, arriving on a sync interval rather than continuously. There is exactly one
writer, the API process. Reads are simple filters and orderings over a few indexed
columns. There is no requirement for concurrent writers, replication, or partitioning.

There is also a deployment consideration. A stated goal is that the whole product runs
from a clean clone with zero API keys and zero external services. Every dependency that
must be installed, started, and connected to before anything works is a place a first
run fails.

## Decision

SQLite, one file, no server process, as the only provider in every environment
including tests and CI.

The Prisma provider is set to `sqlite` with no alternative path. `DATABASE_URL` is
validated at startup to be a `file:` URL, and any host-and-port connection string is a
hard failure rather than a warning.

## Consequences

### What this costs, stated plainly

SQLite has no native enum type. Enum-like columns are `TEXT`, and the authority for
their contents moves out of the database into zod unions in `packages/shared`, validated
at every boundary. This is a genuine loss: the database will accept a bad value written
by something that bypasses the application, so the constraint is only as good as the
discipline around it.

SQLite has no array columns. List fields are stored as JSON `TEXT` and read back through
a zod parse. Querying inside those lists is not possible without a scan, so any filter
that needs to index into a list would require a join table.

SQLite has no case-insensitive collation comparable to citext. Search uses an explicit
`titleLower` shadow column maintained on write, which is one more thing that can fall out
of sync. A test asserts it does not.

SQLite is single-writer. WAL mode lets reads proceed during a write and `busy_timeout`
stops a brief overlap surfacing as an error, but neither makes concurrent writers
possible. All writes go through the API process. This is a real ceiling: a second writer,
whether a background worker or a second instance, is not a configuration change but a
migration to a different database.

There is no network access to the data. Anything wanting to query it needs the file.

### What this buys

A clean clone runs with nothing installed beyond Node and Python. No container to start,
no port to bind, no connection to configure, nothing on the host to collide with. On a
developer machine that already has database servers running for other things, a project
that binds no port cannot conflict with them, and cannot accidentally connect to one
either.

Tests build a real, migrated database per test in a temp directory in milliseconds. They
run in parallel with no shared fixture, no container startup, and no cleanup coordination.
The tests exercise the same DDL that ships, because they replay the committed migration
SQL rather than pushing the schema.

Backup and inspection are file operations.

### When this decision should be revisited

If any of these become true, SQLite stops being the right answer:

- More than one process needs to write, for example a background sync worker running
  separately from the API.
- The data outgrows a single machine, or retention extends far enough that table scans on
  unindexed JSON become the bottleneck.
- Multiple tenants need isolation stronger than a `WHERE` clause.
- Something other than the API needs to query the data directly.

The migration path is real but not free. The schema deliberately avoids Postgres-only
constructs, so the DDL translates, but the JSON `TEXT` columns would want to become
`jsonb`, the shadow column would want to become `citext`, and the zod unions would want to
become native enums. That is a focused piece of work rather than a rewrite.
