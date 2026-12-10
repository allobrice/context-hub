import type { Context, MiddlewareHandler } from 'hono'

import type { ApiError } from '@context-hub/domain/schemas/errors.ts'

import type { AuthService } from '../../../application/auth/AuthService.ts'
import { sameSecret, type UiAuthService } from '../../../application/auth/UiAuthService.ts'
import { sessionCookie, type AuthCookies } from '../authCookies.ts'
import type { AppEnv } from '../env.ts'
import { UNAUTHORIZED } from '../errors.ts'

const BEARER = /^Bearer\s+(\S+)$/i
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
/** En-tête du jeton anti-CSRF (renvoyé par `/api/auth/me`). */
export const CSRF_HEADER = 'X-Chub-CSRF'

/** Extrait le jeton d'un en-tête `Authorization: Bearer <jeton>`, ou null. */
export function bearerToken(header: string | undefined): string | null {
  return BEARER.exec(header ?? '')?.[1] ?? null
}

export interface UiAuthentication {
  readonly service: UiAuthService
  readonly cookies: AuthCookies
  /** Origine du front : seule acceptée pour une mutation par cookie. */
  readonly webOrigin: string
}

export interface AuthenticateOptions {
  /** Chemins exemptés (santé, connexion). */
  readonly publicPaths?: ReadonlySet<string>
  /** Accepte aussi la session cookie de l'UI (canal `ui`) ; absent : Bearer seulement (ex. /mcp). */
  readonly ui?: UiAuthentication
}

const CSRF_REJECTED: ApiError = {
  code: 'FORBIDDEN_ORIGIN',
  message: 'Mutation refusée : origine ou jeton CSRF invalide.',
}

/**
 * Une mutation par cookie exige : `Origin` égal au front (présent), `Sec-Fetch-Site` même origine
 * s'il est envoyé, et l'en-tête `X-Chub-CSRF` égal au jeton de la session.
 */
function csrfRejected(c: Context<AppEnv>, webOrigin: string, csrfToken: string): boolean {
  if (SAFE_METHODS.has(c.req.method)) return false
  if (c.req.header('Origin') !== webOrigin) return true
  const site = c.req.header('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return true
  return !sameSecret(c.req.header(CSRF_HEADER) ?? '', csrfToken)
}

/**
 * Authentifie la requête et pose `user`, `viewer` (portées appliquées par les cas d'usage), `channel`
 * et `csrfToken`. Un en-tête `Authorization: Bearer` l'emporte toujours (canal `agent`, jamais de
 * repli sur le cookie) ; sinon la session cookie de l'UI (canal `ui`, avec contrôle CSRF) si `ui`
 * est fourni. 401 sinon.
 */
export function authenticate(
  auth: AuthService,
  { publicPaths = new Set(), ui }: AuthenticateOptions = {},
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (publicPaths.has(c.req.path)) return next()
    const header = c.req.header('Authorization')
    if (header !== undefined || ui === undefined) {
      const token = bearerToken(header)
      const user = token === null ? null : await auth.authenticate(token)
      if (!user) return unauthorized(c)
      c.set('user', user)
      c.set('viewer', await auth.viewerFor(user.id))
      c.set('channel', 'agent')
      c.set('csrfToken', null)
      return next()
    }
    const sessionId = sessionCookie(c, ui.cookies)
    const session = sessionId === null ? null : await ui.service.authenticate(sessionId)
    if (!session) return unauthorized(c)
    if (csrfRejected(c, ui.webOrigin, session.csrfToken)) return c.json(CSRF_REJECTED, 403)
    c.set('user', session.user)
    c.set('viewer', await auth.viewerFor(session.user.id))
    c.set('channel', 'ui')
    c.set('csrfToken', session.csrfToken)
    return next()
  }
}

function unauthorized(c: Context<AppEnv>): Response {
  c.header('WWW-Authenticate', 'Bearer realm="context-hub"')
  return c.json(UNAUTHORIZED.body, UNAUTHORIZED.status)
}
