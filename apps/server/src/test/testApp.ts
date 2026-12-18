/**
 * Support de test HTTP : l'app complète (composition.ts) sur une base de test seedée (PGlite), avec un
 * journal capturé (pour vérifier qu'aucun contenu n'y fuit) et des helpers de requête authentifiée.
 */
import { toContextId, type ContextId } from '@mnemo/domain/context/types.ts'

import { hashApiToken } from '../application/auth/apiToken.ts'
import type { AuthChannel } from '../application/auth/channel.ts'
import {
  hashSessionId,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
} from '../application/auth/UiAuthService.ts'
import type { Cipher } from '../application/ports/Cipher.ts'
import type { LiveChanges } from '../application/ports/LiveChanges.ts'
import type { QuestionNotifier } from '../application/ports/QuestionNotifier.ts'
import type { Clock } from '../application/ports/Clock.ts'
import type { LogFields, Logger } from '../application/ports/Logger.ts'
import { toUserId, type UserId } from '../application/viewer.ts'
import { composeServer, type UiAuthOptions } from '../composition.ts'
import { createLiveRelay } from '../infrastructure/events/LiveRelay.ts'
import { authCookies } from '../interfaces/http/authCookies.ts'
import { CSRF_HEADER } from '../interfaces/http/middleware/authenticate.ts'
import { PgliteListenSource } from '../infrastructure/events/PgliteListenSource.ts'
import { testCipher } from './testCipher.ts'
import { createTestDatabase, TEST_TOKEN, type TestDatabase } from './testDatabase.ts'

export const WEB_ORIGIN = 'http://localhost:5173'
/** Jeton de Camille, créé par `createTestApp` : pour vérifier les portées entre utilisateurs. */
export const CAMILLE_TOKEN = 'mnemo_camille-test-token-for-test-databases-only'

export interface CapturedLog {
  readonly level: 'info' | 'error'
  readonly event: string
  readonly fields: LogFields
}

export function captureLogger(): { logger: Logger; logs: CapturedLog[] } {
  const logs: CapturedLog[] = []
  return {
    logs,
    logger: {
      info: (event, fields = {}) => logs.push({ level: 'info', event, fields }),
      error: (event, fields = {}) => logs.push({ level: 'error', event, fields }),
    },
  }
}

export interface RequestOptions {
  readonly method?: string
  readonly body?: unknown
  /** Corps brut, envoyé tel quel (ex. JSON malformé). */
  readonly rawBody?: string
  /** Jeton Bearer ; null pour une requête anonyme. Défaut : jeton de Brice. */
  readonly token?: string | null
  /**
   * Canal de la requête, pour Brice et Camille (`TEST_TOKEN`, `CAMILLE_TOKEN`). `ui` (défaut) : la
   * session cookie de l'utilisateur du jeton, avec `Origin` et jeton CSRF, comme le front ; `agent` :
   * le jeton en Bearer, comme une session Claude Code. Tout autre jeton part toujours en Bearer.
   */
  readonly channel?: AuthChannel
  readonly headers?: Record<string, string>
}

export interface TestApp {
  readonly database: TestDatabase
  readonly logs: CapturedLog[]
  request(path: string, options?: RequestOptions): Promise<Response>
  /** `fetch` en process vers l'app (avec un Host local), pour le client MCP du SDK. */
  readonly fetch: (input: string | URL, init?: RequestInit) => Promise<Response>
  readonly mcp: ReturnType<typeof composeServer>['mcp']
  /** Cas d'usage des workspaces (fermeture automatique, appelée par le job de `main.ts`). */
  readonly workspaces: ReturnType<typeof composeServer>['workspaces']
  readonly missions: ReturnType<typeof composeServer>['missions']
  /** Tâches de maintenance câblées par `composition.ts` (celles que lance `main.ts`). */
  readonly maintenance: ReturnType<typeof composeServer>['maintenance']
  close(): Promise<void>
}

let sequence = 0

/** Identifiants prévisibles pour les contextes créés pendant un test. */
function sequentialId(): ContextId {
  sequence += 1
  return toContextId(`ctx-test-${sequence}`)
}

export interface TestAppOptions {
  /** Horloge injectée (ex. `ManualClock`) ; défaut : figée sur `DEMO_NOW`. */
  readonly clock?: Clock
  /** Missions de démo (défaut : oui) ; `false` pour partir d'une file vide. */
  readonly demoMissions?: boolean
  /** Remplace le relais PGlite (ex. relais factice qui compte les abonnés). */
  readonly live?: LiveChanges
  /** Silence maximal du flux SSE avant un ping, en ms. */
  readonly heartbeatMs?: number
  /** Signal d'arrêt du serveur (termine les flux SSE). */
  readonly shutdownSignal?: AbortSignal
  /** Connexion de l'UI (faux GitHub, connexion de dev) ; défaut : Bearer seulement. */
  readonly uiAuth?: UiAuthOptions
  /** Notification Teams des questions ; défaut : aucune (rien ne part sur le réseau). */
  readonly questionNotifier?: QuestionNotifier
  /** Chiffrement du webhook Teams ; défaut : clé de test (`testCipher`). */
  readonly cipher?: Cipher
}

let workspaceSequence = 0

/** Identifiants prévisibles pour les workspaces et claims créés pendant un test. */
function sequentialWorkspaceId(prefix: 'ws' | 'claim'): string {
  workspaceSequence += 1
  return `${prefix}-test-${workspaceSequence}`
}

let missionSequence = 0

/** Identifiants de mission prévisibles. */
function sequentialMissionId(): string {
  missionSequence += 1
  return `mission-test-${missionSequence}`
}

/**
 * Jetons de réservation prévisibles : `chmr_test-1`, `chmr_test-2`… dans l'ordre des prises. Le
 * compteur est propre à chaque application de test (`createTestApp`).
 */
function reservationTokens(): () => string {
  let count = 0
  return () => {
    count += 1
    return `chmr_test-${String(count)}`
  }
}

/** Utilisateurs de test dont `request` sait ouvrir une session cookie (canal `ui`). */
const SESSION_USERS: ReadonlyMap<string, UserId> = new Map([
  [TEST_TOKEN, toUserId('brice')],
  [CAMILLE_TOKEN, toUserId('camille')],
])

export async function createTestApp({
  clock,
  demoMissions = true,
  live: injectedLive,
  heartbeatMs,
  shutdownSignal,
  uiAuth,
  questionNotifier,
  cipher,
}: TestAppOptions = {}): Promise<TestApp> {
  const database = await createTestDatabase({ demoMissions, ...(clock ? { clock } : {}) })
  await database.users.createToken({
    userId: toUserId('camille'),
    tokenHash: hashApiToken(CAMILLE_TOKEN),
    label: 'Test',
    at: database.clock.now(),
  })
  const { logger, logs } = captureLogger()
  // Fenêtre nulle : un changement est diffusé au tour de boucle suivant.
  const live =
    injectedLive ??
    (await createLiveRelay(new PgliteListenSource(database.client), { windowMs: 0, logger }))
  const { app, mcp, workspaces, missions, maintenance } = composeServer(database.db, {
    clock: database.clock,
    logger,
    live,
    ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
    ...(shutdownSignal ? { shutdownSignal } : {}),
    webOrigin: WEB_ORIGIN,
    workspaceName: 'Espace AlloVoisins',
    allowedHosts: ['localhost', '127.0.0.1'],
    newContextId: sequentialId,
    newWorkspaceId: sequentialWorkspaceId,
    newMissionId: sequentialMissionId,
    newReservationToken: reservationTokens(),
    ...(uiAuth ? { uiAuth } : {}),
    ...(questionNotifier ? { questionNotifier } : {}),
    cipher: cipher ?? testCipher(),
  })
  const cookies = authCookies(WEB_ORIGIN)
  /**
   * En-têtes d'une requête du front pour `userId` : sa session cookie, rouverte si elle a expiré ou
   * disparu (horloge avancée, déconnexion). Ouvertures sérialisées : des requêtes concurrentes ne
   * créent pas deux fois la même session.
   */
  let opening: Promise<unknown> = Promise.resolve()
  const sessionHeaders = (userId: UserId): Promise<Record<string, string>> => {
    const run = opening.then(() => ensureSession(userId))
    opening = run.catch(() => undefined)
    return run
  }
  const ensureSession = async (userId: UserId): Promise<Record<string, string>> => {
    const sessionId = `test-session-${userId}`
    const csrfToken = `test-csrf-${userId}`
    const idHash = hashSessionId(sessionId)
    const at = database.clock.now()
    const headers = {
      Cookie: `${cookies.session}=${sessionId}`,
      Origin: WEB_ORIGIN,
      [CSRF_HEADER]: csrfToken,
    }
    if ((await database.uiSessions.find(idHash, at)) !== null) return headers
    await database.uiSessions.delete(idHash)
    await database.uiSessions.create({
      idHash,
      userId,
      csrfToken,
      at,
      idleExpiresAt: new Date(at.getTime() + SESSION_IDLE_MS),
      absoluteExpiresAt: new Date(at.getTime() + SESSION_ABSOLUTE_MS),
      userAgent: null,
      ip: null,
    })
    return headers
  }
  return {
    database,
    logs,
    maintenance,
    request: async (
      path,
      { method = 'GET', body, rawBody, token = TEST_TOKEN, channel = 'ui', headers = {} } = {},
    ) => {
      const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body))
      const sessionUser = token === null ? undefined : SESSION_USERS.get(token)
      const auth =
        token === null
          ? {}
          : channel === 'ui' && sessionUser !== undefined
            ? await sessionHeaders(sessionUser)
            : { Authorization: `Bearer ${token}` }
      const init: RequestInit = {
        method,
        headers: {
          Host: 'localhost',
          ...auth,
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        ...(payload === undefined ? {} : { body: payload }),
      }
      return app.request(path, init)
    },
    fetch: (input, init) => {
      const url = new URL(input)
      const headers = new Headers(init?.headers)
      headers.set('host', url.host)
      return Promise.resolve(app.request(url.href, { ...init, headers }))
    },
    mcp,
    workspaces,
    missions,
    close: async () => {
      await mcp.close()
      await live.close()
      await database.close()
    },
  }
}
