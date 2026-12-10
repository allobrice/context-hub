/**
 * Monte le serveur MCP sur `/mcp`, dans l'app Hono, derrière :
 * 1. la validation du Host (protection contre le DNS rebinding) et de l'Origin, helpers du SDK ;
 * 2. la limite de taille du corps ;
 * 3. le même middleware d'authentification Bearer que l'API REST.
 *
 * Aiguillage par protocole (pattern documenté par le SDK, `isLegacyRequest`) :
 * - 2025 (`initialize`, `Mcp-Session-Id`) → sessions avec état (`LegacySessions`) ;
 * - 2026-07-28 → `createMcpHandler` strict (`legacy: 'reject'`), notifications via `subscriptions/listen`.
 * Une publication ou un archivage notifie les deux (`notifications/resources/list_changed`).
 * Une nouvelle entrée de workspace notifie `notifications/resources/updated` (`workspace://{slug}`)
 * aux seules sessions 2025 membres et abonnées : le bus 2026 (`handler.notify.resourceUpdated`)
 * diffuse à tout flux abonné à l'URI sans contrôle d'appartenance, il n'est donc pas utilisé.
 */
import type { OpenAPIHono } from '@hono/zod-openapi'
import { hostHeaderValidation, originValidation } from '@modelcontextprotocol/hono'
import { createMcpHandler, isLegacyRequest, type AuthInfo } from '@modelcontextprotocol/server'
import { bodyLimit } from 'hono/body-limit'

import type { AuthService } from '../../application/auth/AuthService.ts'
import type { ContextCatalog } from '../../application/mcp/ContextCatalog.ts'
import type { ContextEvents } from '../../application/ports/ContextEvents.ts'
import type { Logger } from '../../application/ports/Logger.ts'
import type { WorkspaceEvents } from '../../application/ports/WorkspaceEvents.ts'
import type { MissionService } from '../../application/missions/MissionService.ts'
import type { WorkspaceService } from '../../application/workspaces/WorkspaceService.ts'
import { workspaceUri } from '@context-hub/domain/workspaces/types.ts'
import type { Viewer } from '../../application/viewer.ts'
import type { AppEnv } from '../http/env.ts'
import { authenticate, bearerToken } from '../http/middleware/authenticate.ts'
import { createContextHubMcpServer } from './contextHubServer.ts'
import { LegacySessions } from './legacySessions.ts'

export const MCP_PATH = '/mcp'

const MAX_MCP_BODY_BYTES = 1024 * 1024
/**
 * Capacités exposées : lecture des contextes publiés, travail dans les workspaces dont on est membre,
 * missions (création, prise, résultat).
 */
const MCP_SCOPES = ['contexts:read', 'workspaces:write', 'missions:write']

export interface McpMountDependencies {
  readonly auth: AuthService
  readonly catalog: ContextCatalog
  readonly events: ContextEvents
  readonly workspaces: WorkspaceService
  readonly missions: MissionService
  readonly workspaceEvents: WorkspaceEvents
  readonly logger: Logger
  /** Noms d'hôte acceptés dans `Host` (sans port). */
  readonly allowedHosts: readonly string[]
  /** Noms d'hôte acceptés dans `Origin` (sans port) ; les clients sans Origin passent. */
  readonly allowedOrigins: readonly string[]
}

export interface McpMount {
  readonly legacySessions: LegacySessions
  close(): Promise<void>
}

/**
 * Viewer de chaque requête MCP (identité et accès repo), retrouvé par l'objet `authInfo` que le
 * handler moderne reçoit tel quel : il ne vit que le temps de la requête.
 */
const requestViewers = new WeakMap<AuthInfo, Viewer>()

function viewerOf(authInfo: AuthInfo | undefined): Viewer {
  const viewer = authInfo === undefined ? undefined : requestViewers.get(authInfo)
  if (viewer === undefined) throw new Error('Requête MCP sans authentification')
  return viewer
}

export function mountMcp(app: OpenAPIHono<AppEnv>, deps: McpMountDependencies): McpMount {
  const createServer = (viewer: Viewer) =>
    createContextHubMcpServer(
      {
        catalog: deps.catalog,
        workspaces: deps.workspaces,
        missions: deps.missions,
        logger: deps.logger,
      },
      viewer,
    )
  const legacy = new LegacySessions(createServer, deps.logger)
  const modern = createMcpHandler((ctx) => createServer(viewerOf(ctx.authInfo)), {
    legacy: 'reject',
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
    onerror: (error) => {
      deps.logger.error('mcp.error', { error: error.name })
    },
  })
  const unsubscribe = deps.events.subscribe(() => {
    legacy.notifyResourcesChanged()
    modern.notify.resourcesChanged()
    modern.notify.promptsChanged()
  })

  const unsubscribeWorkspaces = deps.workspaceEvents.subscribe(({ slug, memberIds }) => {
    legacy.notifyWorkspaceUpdated(workspaceUri(slug), memberIds)
  })

  app.use(MCP_PATH, hostHeaderValidation([...deps.allowedHosts]))
  app.use(MCP_PATH, originValidation([...deps.allowedOrigins]))
  app.use(MCP_PATH, bodyLimit({ maxSize: MAX_MCP_BODY_BYTES }))
  app.use(MCP_PATH, authenticate(deps.auth))
  app.all(MCP_PATH, async (c) => {
    const authInfo: AuthInfo = {
      token: bearerToken(c.req.header('Authorization')) ?? '',
      clientId: c.var.user.id,
      scopes: MCP_SCOPES,
    }
    requestViewers.set(authInfo, c.var.viewer)
    const request = c.req.raw
    if (await isLegacyRequest(request, undefined, { maxRequestBodySize: MAX_MCP_BODY_BYTES }))
      return legacy.handle(request, c.var.viewer, authInfo)
    return modern.fetch(request, { authInfo })
  })

  return {
    legacySessions: legacy,
    close: async () => {
      unsubscribe()
      unsubscribeWorkspaces()
      await Promise.all([legacy.closeAll(), modern.close()])
    },
  }
}
