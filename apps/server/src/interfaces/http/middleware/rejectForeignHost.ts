import type { MiddlewareHandler } from 'hono'

import type { ApiError } from '@context-hub/domain/schemas/errors.ts'

import type { AppEnv } from '../env.ts'

/** Nom d'hôte d'un en-tête `Host` (port et casse ignorés), ou null s'il est illisible. */
function hostnameOf(host: string | undefined): string | null {
  if (host === undefined || host === '') return null
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return null
  }
}

/**
 * Refuse (403) une requête dont le `Host` n'est pas un nom attendu : protège du DNS rebinding (un
 * site tiers dont le nom résout vers le serveur) et des requêtes adressées à un autre nom. Même
 * règle que `/mcp`. `exempt` : chemins ouverts à tout `Host` (sonde de santé du conteneur).
 */
export function rejectForeignHost(
  allowedHosts: readonly string[],
  exempt: ReadonlySet<string> = new Set(),
): MiddlewareHandler<AppEnv> {
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()))
  return async (c, next) => {
    if (exempt.has(c.req.path)) return next()
    const hostname = hostnameOf(c.req.header('Host'))
    if (hostname !== null && allowed.has(hostname)) return next()
    const body: ApiError = { code: 'FORBIDDEN_ORIGIN', message: 'Hôte non autorisé.' }
    return c.json(body, 403)
  }
}
