import { bootstrapConfig } from './config/env.js'
import { connect } from './db/client.js'
import { buildApp } from './http/app.js'
import { buildSources } from './sources/registry.js'

async function main(): Promise<void> {
  const config = bootstrapConfig()
  const db = await connect(config.DATABASE_URL)
  const sources = buildSources(config)

  const app = await buildApp({ db, config, sources })

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`${signal} received, shutting down`)
    await app.close()
    await db.$disconnect()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))

  await app.listen({ port: config.API_PORT, host: '0.0.0.0' })
  console.log(`beacon api listening on :${config.API_PORT}`)
  console.log(`sources enabled: ${config.SIGNAL_SOURCES.join(', ')}`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
