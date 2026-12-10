import type { Middleware } from 'openapi-fetch'

/** En-tête du jeton anti-CSRF, exigé par le serveur sur les mutations par session cookie. */
export const CSRF_HEADER = 'X-Mnemo-CSRF'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Jeton anti-CSRF de la session courante, lu sur `GET /api/auth/me` (`HttpSessionRepository`) et
 * ajouté aux mutations. Gardé en mémoire seulement : jamais dans le stockage du navigateur.
 */
export class CsrfToken {
  private value: string | null = null

  set(token: string | null): void {
    this.value = token
  }

  get(): string | null {
    return this.value
  }
}

/** Middleware `openapi-fetch` : ajoute `X-Mnemo-CSRF` aux mutations quand un jeton est connu. */
export function csrfMiddleware(token: CsrfToken): Middleware {
  return {
    onRequest({ request }) {
      const value = token.get()
      if (value !== null && !SAFE_METHODS.has(request.method))
        request.headers.set(CSRF_HEADER, value)
      return request
    },
  }
}
