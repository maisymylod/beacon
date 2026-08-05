import { SignalSchema } from '@beacon/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '../test-support/database.js'
import { parseStringArrayColumn } from './json.js'
import { seed } from './seed.js'
import { SEED_PROJECTS, SEED_SIGNALS } from './seed-data.js'

describe('seed', () => {
  let ctx: TestDb

  beforeEach(async () => {
    ctx = await createTestDb()
  })

  afterEach(async () => {
    await ctx.cleanup()
  })

  it('applies the committed migration SQL, not just the schema file', async () => {
    const mode = await ctx.db.$queryRawUnsafe<{ journal_mode: string }[]>('PRAGMA journal_mode')
    expect(mode[0]?.journal_mode.toLowerCase()).toBe('wal')
  })

  it('inserts every seed signal', async () => {
    const result = await seed(ctx.db)
    expect(result.created).toBe(SEED_SIGNALS.length)
    expect(result.updated).toBe(0)
    expect(await ctx.db.signal.count()).toBe(SEED_SIGNALS.length)
  })

  // The mock source shares its idempotency behaviour with the real adapters, so
  // this is the same property the ingest pipeline depends on.
  it('is idempotent: re-seeding updates in place rather than duplicating', async () => {
    await seed(ctx.db)
    const second = await seed(ctx.db)

    expect(second.created).toBe(0)
    expect(second.updated).toBe(SEED_SIGNALS.length)
    expect(await ctx.db.signal.count()).toBe(SEED_SIGNALS.length)
  })

  it('produces rows that satisfy the shared wire contract', async () => {
    await seed(ctx.db)
    const rows = await ctx.db.signal.findMany()

    for (const row of rows) {
      const candidate = {
        id: row.id,
        source: row.source,
        sourceId: row.sourceId,
        idempotencyKey: row.idempotencyKey,
        kind: row.kind,
        title: row.title,
        body: row.body,
        url: row.url,
        state: row.state,
        author: row.author,
        project: row.project,
        labels: parseStringArrayColumn('labelsJson', row.labelsJson),
        severity: row.severity,
        diffSize: row.diffSize,
        dueAt: row.dueAt?.toISOString() ?? null,
        sourceCreatedAt: row.sourceCreatedAt.toISOString(),
        sourceUpdatedAt: row.sourceUpdatedAt.toISOString(),
        ingestedAt: row.ingestedAt.toISOString(),
      }

      const result = SignalSchema.safeParse(candidate)
      expect(result.success, `${row.sourceId}: ${result.error?.message ?? ''}`).toBe(true)
    }
  })

  it('maintains the lowercase shadow column used for search', async () => {
    await seed(ctx.db)
    const rows = await ctx.db.signal.findMany({ select: { title: true, titleLower: true } })
    for (const row of rows) {
      expect(row.titleLower).toBe(row.title.toLowerCase())
    }
  })

  it('only references the declared projects, so the fixture org stays coherent', async () => {
    await seed(ctx.db)
    const projects = await ctx.db.signal.findMany({ select: { project: true } })
    const declared = new Set<string>(SEED_PROJECTS)

    for (const { project } of projects) {
      expect(project).not.toBeNull()
      expect(declared.has(project as string), `unexpected project: ${project}`).toBe(true)
    }
  })

  it('covers the scoring paths the triage board needs to demonstrate', async () => {
    await seed(ctx.db)
    const now = Date.now()
    const rows = await ctx.db.signal.findMany({ select: { dueAt: true } })
    const due = rows.map((r) => r.dueAt)

    expect(due.some((d) => d === null)).toBe(true)
    expect(due.some((d) => d !== null && d.getTime() < now)).toBe(true)
    expect(due.some((d) => d !== null && d.getTime() > now)).toBe(true)
  })

  it('enforces the unique constraint on (source, sourceId)', async () => {
    await seed(ctx.db)
    const first = await ctx.db.signal.findFirstOrThrow()

    await expect(
      ctx.db.signal.create({
        data: {
          source: first.source,
          sourceId: first.sourceId,
          idempotencyKey: 'a-different-key',
          kind: first.kind,
          title: first.title,
          titleLower: first.titleLower,
          body: null,
          url: null,
          state: first.state,
          author: null,
          project: null,
          labelsJson: '[]',
          severity: null,
          diffSize: null,
          dueAt: null,
          sourceCreatedAt: first.sourceCreatedAt,
          sourceUpdatedAt: first.sourceUpdatedAt,
          rawJson: '{}',
        },
      }),
    ).rejects.toThrow()
  })

  it('cascades estimates when a signal is deleted', async () => {
    await seed(ctx.db)
    const signal = await ctx.db.signal.findFirstOrThrow()
    await ctx.db.signalEstimate.create({ data: { signalId: signal.id, effort: 2 } })

    await ctx.db.signal.delete({ where: { id: signal.id } })

    expect(await ctx.db.signalEstimate.count({ where: { signalId: signal.id } })).toBe(0)
  })
})
