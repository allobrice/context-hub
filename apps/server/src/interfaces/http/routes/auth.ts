import { createRoute, type OpenAPIHono } from '@hono/zod-openapi'
import type { Context } from 'hono'
import {
  AuthMeSchema,
  AuthProvidersSchema,
  DevLoginInputSchema,
} from '@context-hub/domain/schemas/auth.ts'

import {
  LoginRefusedError,
  type SessionMeta,
  type UiAuthService,
} from '../../../application/auth/UiAuthService.ts'
import type { Clock } from '../../../application/ports/Clock.ts'
import { toUserId } from '../../../application/viewer.ts'
import {
  clearSessionCookie,
  sessionCookie,
  setPendingCookie,
  setSessionCookie,
  takePendingCookie,
  type AuthCookies,
} from '../authCookies.ts'
import type { AppEnv } from '../env.ts'
import { UNAUTHORIZED } from '../errors.ts'
import { ERROR_RESPONSES, json } from '../schemas.ts'

export const LOGIN_PATH = '/api/auth/login'
export const CALLBACK_PATH = '/api/auth/callback'
export const DEV_LOGIN_PATH = '/api/auth/dev-login'
export const PROVIDERS_PATH = '/api/auth/providers'
/** Routes de connexion : sans authentification préalable. */
export const PUBLIC_AUTH_PATHS = [
  LOGIN_PATH,
  CALLBACK_PATH,
  DEV_LOGIN_PATH,
  PROVIDERS_PATH,
] as const
/** Page de l'UI qui affiche une connexion refusée (`?error=<raison>`). */
const LOGIN_PAGE = '/login'

const meRoute = createRoute({
  method: 'get',
  path: '/api/auth/me',
  tags: ['Connexion'],
  summary: 'Utilisateur courant, canal d’authentification et jeton anti-CSRF',
  responses: {
    200: json(AuthMeSchema, 'Utilisateur authentifié'),
    401: ERROR_RESPONSES[401],
    500: ERROR_RESPONSES[500],
  },
})

const logoutRoute = createRoute({
  method: 'post',
  path: '/api/auth/logout',
  tags: ['Connexion'],
  summary: 'Ferme la session cookie de l’UI (sans effet pour un jeton Bearer)',
  responses: {
    204: { description: 'Session fermée' },
    401: ERROR_RESPONSES[401],
    403: ERROR_RESPONSES[403],
    500: ERROR_RESPONSES[500],
  },
})

const providersRoute = createRoute({
  method: 'get',
  path: PROVIDERS_PATH,
  tags: ['Connexion'],
  summary: 'Moyens de connexion offerts (sans authentification)',
  security: [],
  responses: { 200: json(AuthProvidersSchema, 'Moyens de connexion') },
})

const devLoginRoute = createRoute({
  method: 'post',
  path: DEV_LOGIN_PATH,
  tags: ['Connexion'],
  summary: 'Connexion de dev sans GitHub (404 si elle n’est pas activée)',
  security: [],
  request: { body: { content: { 'application/json': { schema: DevLoginInputSchema } } } },
  responses: {
    204: { description: 'Session ouverte (cookie)' },
    400: ERROR_RESPONSES[400],
    401: ERROR_RESPONSES[401],
    403: ERROR_RESPONSES[403],
    404: ERROR_RESPONSES[404],
    500: ERROR_RESPONSES[500],
  },
})

export interface AuthRoutesDependencies {
  readonly service: UiAuthService
  readonly cookies: AuthCookies
  readonly webOrigin: string
  readonly clock: Clock
}

function meta(c: Context<AppEnv>): SessionMeta {
  const forwarded = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim()
  return {
    userAgent: c.req.header('User-Agent')?.slice(0, 300) ?? null,
    ip: forwarded ? forwarded.slice(0, 64) : null,
  }
}

function refusedRedirect(c: Context<AppEnv>, reason: string): Response {
  return c.redirect(`${LOGIN_PAGE}?error=${encodeURIComponent(reason)}`, 302)
}

/**
 * Connexion de l'UI : aller-retour GitHub (`/login` → GitHub → `/callback`), session cookie,
 * `/me`, `/logout`, et la connexion de dev (`/dev-login`, montée seulement si activée).
 * `/login` et `/callback` sont des navigations du navigateur : hors du contrat OpenAPI.
 */
export function registerAuthRoutes(app: OpenAPIHono<AppEnv>, deps: AuthRoutesDependencies): void {
  const { service, cookies, webOrigin, clock } = deps
  const redirectUri = new URL(CALLBACK_PATH, webOrigin).toString()

  app.get(LOGIN_PATH, (c) => {
    if (!service.githubEnabled) return refusedRedirect(c, 'unavailable')
    const { url, pending } = service.startLogin(c.req.query('returnTo'), redirectUri)
    setPendingCookie(c, cookies, pending)
    return c.redirect(url, 302)
  })

  app.get(CALLBACK_PATH, async (c) => {
    const pending = takePendingCookie(c, cookies)
    const code = c.req.query('code')
    const state = c.req.query('state')
    // L'utilisateur a refusé l'autorisation, ou GitHub renvoie une erreur.
    if (code === undefined || state === undefined) return refusedRedirect(c, 'code_rejected')
    try {
      const { session, returnTo } = await service.completeLogin({
        code,
        state,
        pending,
        redirectUri,
        meta: meta(c),
      })
      setSessionCookie(c, cookies, session.id, session.absoluteExpiresAt, clock.now())
      return c.redirect(returnTo, 302)
    } catch (error) {
      if (error instanceof LoginRefusedError) return refusedRedirect(c, error.reason)
      throw error
    }
  })

  app.openapi(meRoute, (c) =>
    c.json(
      {
        user: { id: c.var.user.id, name: c.var.user.name },
        channel: c.var.channel,
        csrfToken: c.var.csrfToken,
      },
      200,
    ),
  )

  app.openapi(logoutRoute, async (c) => {
    const sessionId = c.var.channel === 'ui' ? sessionCookie(c, cookies) : null
    if (sessionId !== null) {
      await service.logout(sessionId)
      clearSessionCookie(c, cookies)
    }
    return c.body(null, 204)
  })

  app.openapi(providersRoute, (c) =>
    c.json({ github: service.githubEnabled, devLogin: service.devLoginEnabled }, 200),
  )

  app.openapi(devLoginRoute, async (c) => {
    if (!service.devLoginEnabled) return c.notFound()
    // Route publique : la mutation doit venir du front lui-même (pas de CSRF de connexion).
    if (c.req.header('Origin') !== webOrigin) {
      return c.json({ code: 'FORBIDDEN_ORIGIN' as const, message: 'Origine non autorisée.' }, 403)
    }
    try {
      const session = await service.devLoginAs(toUserId(c.req.valid('json').userId), meta(c))
      setSessionCookie(c, cookies, session.id, session.absoluteExpiresAt, clock.now())
      return c.body(null, 204)
    } catch (error) {
      if (error instanceof LoginRefusedError) return c.json(UNAUTHORIZED.body, 401)
      throw error
    }
  })
}
