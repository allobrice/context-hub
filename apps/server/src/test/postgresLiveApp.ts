/**
 * Support de test de bout en bout du temps réel sur un vrai Postgres : base neuve migrée, jeton de
 * dev, relais branché sur `PgListenSource` (le même que `main.ts`) et app complète (`composeServer`).
 */
import { systemClock } from '../application/ports/Clock.ts'
import { composeServer } from '../composition.ts'
import { openDatabase } from '../infrastructure/db/connection.ts'
import { seedEmptyWorkspace } from '../infrastructure/db/seed/seedDemoData.ts'
import { createLiveRelay } from '../infrastructure/events/LiveRelay.ts'
import { PgListenSource } from '../infrastructure/events/PgListenSource.ts'
import { createPostgresDatabase } from './concurrency/postgresDatabase.ts'
import { captureLogger, WEB_ORIGIN } from './testApp.ts'

const TOKEN = 'mnemo_postgres-live-test-token-for-test-databases-only'

export interface PostgresLiveApp {
  /** Les vrais services de `composeServer` (même base que le flux SSE). */
  readonly missions: ReturnType<typeof composeServer>['missions']
  readonly workspaces: ReturnType<typeof composeServer>['workspaces']
  /** URL de la base : un autre client `pg` y écrit comme le ferait une CLI. */
  readonly url: string
  request(path: string, init?: { readonly signal?: AbortSignal }): Promise<Response>
  close(): Promise<void>
}

export async function createPostgresLiveApp(): Promise<PostgresLiveApp> {
  const database = await createPostgresDatabase()
  const handle = await openDatabase(database.url)
  await seedEmptyWorkspace(handle.db, { now: systemClock.now(), token: TOKEN })
  const { logger } = captureLogger()
  const live = await createLiveRelay(new PgListenSource(database.url, { logger }), {
    windowMs: 0,
    logger,
  })
  const shutdown = new AbortController()
  const { app, mcp, missions, workspaces } = composeServer(handle.db, {
    clock: systemClock,
    logger,
    live,
    shutdownSignal: shutdown.signal,
    webOrigin: WEB_ORIGIN,
    workspaceName: 'Espace de test',
    allowedHosts: ['localhost', '127.0.0.1'],
  })
  return {
    missions,
    workspaces,
    url: database.url,
    request: (path, init = {}) =>
      Promise.resolve(
        app.request(path, {
          headers: { Host: 'localhost', Authorization: `Bearer ${TOKEN}` },
          ...(init.signal ? { signal: init.signal } : {}),
        }),
      ),
    close: async () => {
      // Ordre : flux SSE terminés, puis écoute, puis pool, puis base.
      shutdown.abort()
      await mcp.close()
      await live.close()
      await handle.close()
      await database.drop()
    },
  }
}
