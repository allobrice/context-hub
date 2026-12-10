import { OpenAPIHono } from '@hono/zod-openapi'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'

import type { AuthService } from '../../application/auth/AuthService.ts'
import type { UiAuthService } from '../../application/auth/UiAuthService.ts'
import type { Clock } from '../../application/ports/Clock.ts'
import type { ContextService } from '../../application/contexts/ContextService.ts'
import type { LiveChanges } from '../../application/ports/LiveChanges.ts'
import type { Logger } from '../../application/ports/Logger.ts'
import type { TaxonomyService } from '../../application/taxonomy/TaxonomyService.ts'
import type { OverviewService } from '../../application/overview/OverviewService.ts'
import type { ApiTokenService } from '../../application/auth/ApiTokenService.ts'
import type { MissionService } from '../../application/missions/MissionService.ts'
import type { WorkspaceService } from '../../application/workspaces/WorkspaceService.ts'
import { authCookies } from './authCookies.ts'
import type { AppEnv } from './env.ts'
import { handleError, notFound, validationHook } from './errors.ts'
import { authenticate, CSRF_HEADER } from './middleware/authenticate.ts'
import { rejectCrossOriginMutations } from './middleware/rejectCrossOriginMutations.ts'
import { rejectForeignHost } from './middleware/rejectForeignHost.ts'
import { requireHumanChannel } from './channelPolicy.ts'
import { requestLogging } from './middleware/requestLogging.ts'
import { PUBLIC_AUTH_PATHS, registerAuthRoutes } from './routes/auth.ts'
import { DEFAULT_HEARTBEAT_MS, registerEventsRoutes } from './routes/events.ts'
import { registerContextRoutes } from './routes/contexts.ts'
import { registerTaxonomyRoutes } from './routes/taxonomy.ts'
import { registerMissionRoutes } from './routes/missions.ts'
import { registerTokenRoutes } from './routes/tokens.ts'
import { registerWorkspaceRoutes } from './routes/workspaces.ts'
import { HEALTH_PATH, registerOverviewRoutes } from './routes/overview.ts'

export const OPENAPI_PATH = '/api/openapi.json'

/** Corps de requête maximal : un contexte fait au plus 500 000 caractères (schéma du brouillon). */
const MAX_BODY_BYTES = 2 * 1024 * 1024

export interface HttpAppDependencies {
  readonly auth: AuthService
  /** Sessions de l'UI (connexion GitHub, cookie, CSRF). */
  readonly uiAuth: UiAuthService
  readonly clock: Clock
  readonly contexts: ContextService
  readonly taxonomy: TaxonomyService
  readonly overview: OverviewService
  readonly workspaces: WorkspaceService
  readonly missions: MissionService
  readonly tokens: ApiTokenService
  readonly live: LiveChanges
  /** Silence maximal du flux SSE avant un ping (ms) ; défaut 25 s. */
  readonly heartbeatMs?: number
  /** Signal d'arrêt du serveur : termine les flux SSE ouverts. */
  readonly shutdownSignal?: AbortSignal
  readonly logger: Logger
  /** Seule origine autorisée par CORS (le front). */
  readonly webOrigin: string
  /** Noms d'hôte acceptés dans `Host` sur `/api` (sauf la sonde de santé). */
  readonly allowedHosts: readonly string[]
}

export const OPENAPI_DOCUMENT = {
  openapi: '3.1.0',
  info: {
    title: 'Context Hub API',
    version: '1.0.0',
    description:
      'API REST de Context Hub. Authentification : session cookie de l’UI (mutations : en-tête `X-Mnemo-CSRF`, jeton de /api/auth/me) ou `Authorization: Bearer <jeton>` (sessions Claude Code), sauf /api/health. Erreurs : `{ code, message, details? }`.',
  },
  security: [{ bearerAuth: [] }],
}

/** Application Hono : `/api/*` (REST + contrat OpenAPI). Le serveur MCP s'y montera sur `/mcp`. */
export function createHttpApp(deps: HttpAppDependencies): OpenAPIHono<AppEnv> {
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook })

  app.use('*', requestId())
  app.use('*', requestLogging(deps.logger))
  app.use('/api/*', rejectForeignHost(deps.allowedHosts, new Set([HEALTH_PATH])))
  app.use(
    '/api/*',
    cors({
      origin: deps.webOrigin,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowHeaders: ['Authorization', 'Content-Type', CSRF_HEADER],
      maxAge: 600,
    }),
  )
  app.use('/api/*', rejectCrossOriginMutations(deps.webOrigin))
  app.use('/api/*', bodyLimit({ maxSize: MAX_BODY_BYTES }))
  const cookies = authCookies(deps.webOrigin)
  app.use(
    '/api/*',
    authenticate(deps.auth, {
      publicPaths: new Set([HEALTH_PATH, ...PUBLIC_AUTH_PATHS]),
      ui: { service: deps.uiAuth, cookies, webOrigin: deps.webOrigin },
    }),
  )
  app.use('/api/*', requireHumanChannel())

  registerAuthRoutes(app, {
    service: deps.uiAuth,
    cookies,
    webOrigin: deps.webOrigin,
    clock: deps.clock,
  })
  registerOverviewRoutes(app, deps.overview)
  registerContextRoutes(app, deps.contexts)
  registerTaxonomyRoutes(app, deps.taxonomy)
  registerWorkspaceRoutes(app, deps.workspaces)
  registerMissionRoutes(app, deps.missions)
  registerTokenRoutes(app, deps.tokens)
  registerEventsRoutes(
    app,
    deps.live,
    deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
    deps.shutdownSignal,
  )

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'Jeton d’API Context Hub (préfixe mnemo_).',
  })
  app.doc31(OPENAPI_PATH, OPENAPI_DOCUMENT)

  app.notFound(notFound)
  app.onError(handleError(deps.logger))
  return app
}
