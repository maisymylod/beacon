import { bootstrapConfig } from '../config/env.js'
import { connect, type Db } from './client.js'
import { serializeJsonColumn } from './json.js'
import { SEED_SIGNALS, type SeedSignal } from './seed-data.js'

/**
 * Seeds the mock signal source.
 *
 * Idempotent by construction: every row is upserted on the same idempotency key the
 * real ingest pipeline uses, so running this twice produces the same database as
 * running it once. That is the property the mock source shares with the real ones,
 * and it is worth having here rather than only in tests, because "re-run the seed"
 * is something a person does casually while demoing.
 */

const MS_PER_DAY = 86_400_000

function daysFrom(base: Date, days: number): Date {
  return new Date(base.getTime() + days * MS_PER_DAY)
}

/** Mirrors the mock adapter's key derivation: stable origin fields, never ingest time. */
export function mockIdempotencyKey(signal: Pick<SeedSignal, 'source' | 'sourceId'>): string {
  return `${signal.source}:${signal.sourceId}`
}

export async function seed(
  db: Db,
  now: Date = new Date(),
): Promise<{ created: number; updated: number }> {
  let created = 0
  let updated = 0

  for (const spec of SEED_SIGNALS) {
    const idempotencyKey = mockIdempotencyKey(spec)
    const existing = await db.signal.findUnique({ where: { idempotencyKey } })

    const data = {
      source: spec.source,
      sourceId: spec.sourceId,
      idempotencyKey,
      kind: spec.kind,
      title: spec.title,
      titleLower: spec.title.toLowerCase(),
      body: spec.body,
      url: `https://example.invalid/${spec.project}/${encodeURIComponent(spec.sourceId)}`,
      state: spec.state,
      author: spec.author,
      project: spec.project,
      labelsJson: serializeJsonColumn(spec.labels),
      severity: spec.severity,
      diffSize: spec.diffSize,
      dueAt: spec.dueInDays === null ? null : daysFrom(now, spec.dueInDays),
      sourceCreatedAt: daysFrom(now, -spec.createdDaysAgo),
      sourceUpdatedAt: daysFrom(now, -spec.updatedDaysAgo),
      rawJson: serializeJsonColumn({ seededFrom: 'mock', spec }),
    }

    await db.signal.upsert({
      where: { idempotencyKey },
      create: data,
      update: data,
    })

    if (existing) updated += 1
    else created += 1
  }

  return { created, updated }
}

async function main(): Promise<void> {
  const config = bootstrapConfig()
  const db = await connect(config.DATABASE_URL)

  try {
    const { created, updated } = await seed(db)
    const total = await db.signal.count()
    console.log(
      `seeded mock signals: ${created} created, ${updated} updated, ${total} total in the database`,
    )
  } finally {
    await db.$disconnect()
  }
}

// Only run when executed directly, so tests can import `seed` without side effects.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
