import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'

import { PENDING_LOGIN_MS, type PendingLogin } from '../../application/auth/UiAuthService.ts'

/**
 * Cookies de l'UI. En HTTPS : préfixe `__Host-` (Secure, Path=/, sans Domain : ni un sous-domaine
 * ni un réseau ne peut les poser). En dev sur http://localhost : mêmes cookies sans `Secure`.
 * Toujours HttpOnly et SameSite=Lax (le retour de GitHub est une navigation de premier niveau).
 */
export interface AuthCookies {
  readonly session: string
  readonly pending: string
  readonly secure: boolean
}

export function authCookies(webOrigin: string): AuthCookies {
  const secure = new URL(webOrigin).protocol === 'https:'
  const prefix = secure ? '__Host-' : ''
  return { session: `${prefix}mnemo_session`, pending: `${prefix}mnemo_login`, secure }
}

const PendingSchema = z.object({
  state: z.string().min(1).max(200),
  codeVerifier: z.string().min(1).max(200),
  returnTo: z.string().max(2000),
})

function options(cookies: AuthCookies, maxAgeSeconds: number) {
  return {
    path: '/',
    httpOnly: true,
    secure: cookies.secure,
    sameSite: 'Lax',
    maxAge: maxAgeSeconds,
  } as const
}

export function setSessionCookie(
  c: Context,
  cookies: AuthCookies,
  sessionId: string,
  expiresAt: Date,
  now: Date,
): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000))
  setCookie(c, cookies.session, sessionId, options(cookies, maxAge))
}

export function sessionCookie(c: Context, cookies: AuthCookies): string | null {
  return getCookie(c, cookies.session) ?? null
}

export function clearSessionCookie(c: Context, cookies: AuthCookies): void {
  deleteCookie(c, cookies.session, options(cookies, 0))
}

export function setPendingCookie(c: Context, cookies: AuthCookies, pending: PendingLogin): void {
  const value = Buffer.from(JSON.stringify(pending), 'utf8').toString('base64url')
  setCookie(c, cookies.pending, value, options(cookies, PENDING_LOGIN_MS / 1000))
}

/** Connexion en cours lue (puis effacée) : null si absente ou illisible. */
export function takePendingCookie(c: Context, cookies: AuthCookies): PendingLogin | null {
  const raw = getCookie(c, cookies.pending)
  deleteCookie(c, cookies.pending, options(cookies, 0))
  if (raw === undefined) return null
  try {
    const parsed = PendingSchema.safeParse(
      JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
