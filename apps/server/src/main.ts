/** Démarrage du serveur : configuration, base (migrée), composition, écoute HTTP. */
import { serve } from '@hono/node-server'

import { runMaintenance } from './application/maintenance.ts'
import { systemClock } from './application/ports/Clock.ts'
import { closeHttpServer } from './shutdown.ts'
import { toUserId } from './application/viewer.ts'
import { composeServer } from './composition.ts'
import { readServerConfig } from './infrastructure/config/env.ts'
import { AesGcmCipher } from './infrastructure/crypto/AesGcmCipher.ts'
import { openDatabase } from './infrastructure/db/connection.ts'
import { acquireInstanceLock } from './infrastructure/db/instanceLock.ts'
import { createLiveRelay } from './infrastructure/events/LiveRelay.ts'
import { PgListenSource } from './infrastructure/events/PgListenSource.ts'
import { GitHubIdentityProvider } from './infrastructure/identity/GitHubIdentityProvider.ts'
import { consoleLogger } from './infrastructure/logging/jsonLogger.ts'
import { TeamsWorkflowNotifier } from './infrastructure/notifications/TeamsWorkflowNotifier.ts'

const config = readServerConfig()
// Une seule instance par base, prise avant les migrations ; perdue (connexion coupée), le serveur
// s'arrête : le superviseur (Docker `restart`) le relance, qui reprend le verrou s'il est libre.
const instanceLock = await acquireInstanceLock(config.databaseUrl, {
  onLost: (error) => {
    consoleLogger.error('instance_lock.lost', { error: error.message })
    process.exit(1)
  },
})
const database = await openDatabase(config.databaseUrl, {
  // Connexion inactive perdue (Postgres redémarré) : le pool en rouvre une à la requête suivante.
  onPoolError: (error) => {
    consoleLogger.error('db.pool_error', { error: error.name })
  },
})
const shutdownController = new AbortController()
const live = await createLiveRelay(
  new PgListenSource(config.databaseUrl, { logger: consoleLogger }),
  { logger: consoleLogger },
)
const { app, mcp, maintenance, workspaces } = composeServer(database.db, {
  clock: systemClock,
  logger: consoleLogger,
  live,
  shutdownSignal: shutdownController.signal,
  webOrigin: config.webOrigin,
  workspaceName: config.workspaceName,
  allowedHosts: config.allowedHosts,
  // Webhook chiffré par la même clé que les refresh tokens (`uiAuth.cipher`) : sans clé, refusé.
  questionNotifier: new TeamsWorkflowNotifier(),
  uiAuth: {
    identity: config.github === null ? null : new GitHubIdentityProvider(config.github),
    cipher:
      config.encryptionKey === null
        ? null
        : new AesGcmCipher(config.encryptionKey, config.previousEncryptionKeys),
    githubLinks: new Map(
      [...config.githubLinks].map(([login, userId]) => [login, toUserId(userId)] as const),
    ),
    devLogin: config.devLogin,
    repoOrg: config.github?.org ?? null,
  },
})
consoleLogger.info('auth.config', {
  github: config.github !== null,
  devLogin: config.devLogin,
})

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  consoleLogger.info('server.listening', { url: `http://${info.address}:${info.port}` })
})

/**
 * Maintenance au démarrage puis toutes les heures (fermeture des workspaces inactifs, purge des claims
 * expirés…). La libération des réservations expirées ne dépend pas de cette boucle : elle est aussi
 * faite dans la transaction des écritures concernées.
 */
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000

void runMaintenance(maintenance, consoleLogger)
const maintenanceTimer = setInterval(
  () => void runMaintenance(maintenance, consoleLogger),
  MAINTENANCE_INTERVAL_MS,
)
maintenanceTimer.unref()

/** Délai laissé aux requêtes en cours avant de couper les connexions restantes. */
const SHUTDOWN_GRACE_MS = 10_000
/**
 * Délai laissé aux notifications Teams en cours. Avec `SHUTDOWN_GRACE_MS`, l'arrêt reste sous le
 * `stop_grace_period` de 15 s des fichiers compose.
 */
const NOTIFICATION_GRACE_MS = 3_000

function shutdown(): void {
  clearInterval(maintenanceTimer)
  // Ferme d'abord les sessions MCP et le relais (arrêt de l'écoute), puis termine les flux SSE de
  // /api/events (sinon `server.close` attendrait leur fin) ; les autres requêtes sont menées à terme.
  // Plus aucune notification Teams ne part ; celles en cours ont NOTIFICATION_GRACE_MS pour finir.
  void Promise.allSettled([
    mcp.close(),
    live.close(),
    workspaces.stopNotifications(NOTIFICATION_GRACE_MS),
  ]).then(async () => {
    shutdownController.abort()
    await closeHttpServer(server, SHUTDOWN_GRACE_MS)
    await database.close().finally(() => instanceLock.release().finally(() => process.exit(0)))
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
