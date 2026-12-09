import type { MiddlewareHandler } from 'hono'

import type { AppEnv } from './env.ts'

/**
 * Mutations ouvertes aux jetons d'agent (sessions Claude Code, plugin) : ce que le plugin appelle en
 * REST. Toute autre mutation de `/api` est une action humaine, réservée au canal `ui` (session
 * cookie) : valider, rejeter, créer ou éditer une mission, écrire un contexte, la taxonomie,
 * administrer un workspace. Refus par défaut : une route ajoutée sans être listée ici est humaine.
 * Format : `MÉTHODE /chemin`, paramètres en `{nom}` comme dans le contrat OpenAPI.
 */
export const AGENT_MUTATIONS = [
  'POST /api/workspaces',
  'POST /api/workspaces/{slug}/join',
  'POST /api/workspaces/{slug}/heartbeat',
  'POST /api/workspaces/{slug}/sync',
  'POST /api/workspaces/{slug}/check-write',
  'POST /api/workspaces/{slug}/release',
  'POST /api/workspaces/{slug}/entries',
  'POST /api/workspaces/{slug}/claims',
  'DELETE /api/workspaces/{slug}/claims/{id}',
  'POST /api/missions/take',
  'POST /api/missions/{slug}/heartbeat',
  // Une session y prouve qu'elle tient la mission (session + jeton de réservation) : voir la route.
  'POST /api/missions/{slug}/release',
] as const

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export const HUMAN_CHANNEL_REQUIRED = {
  code: 'HUMAN_CHANNEL_REQUIRED',
  message: 'Action réservée à l’UI connectée : un jeton d’agent ne peut pas la faire.',
} as const

function toMatcher(rule: string): { readonly method: string; readonly path: RegExp } {
  const [method = '', template = ''] = rule.split(' ')
  const pattern = template
    .split('/')
    .map((segment) => (/^\{\w+\}$/.test(segment) ? '[^/]+' : segment))
    .join('/')
  return { method, path: new RegExp(`^${pattern}$`) }
}

const AGENT_MATCHERS = AGENT_MUTATIONS.map(toMatcher)

/** Une mutation est-elle ouverte au canal `agent` ? */
export function isAgentMutation(method: string, path: string): boolean {
  return AGENT_MATCHERS.some((rule) => rule.method === method && rule.path.test(path))
}

/**
 * Après `authenticate` : refuse en 403 `HUMAN_CHANNEL_REQUIRED` une mutation humaine faite avec un
 * jeton d'agent. Les lectures restent ouvertes aux deux canaux ; les routes publiques (sans canal)
 * ne sont pas concernées.
 */
export function requireHumanChannel(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('channel') !== 'agent' || SAFE_METHODS.has(c.req.method)) return next()
    if (isAgentMutation(c.req.method, c.req.path)) return next()
    return c.json(HUMAN_CHANNEL_REQUIRED, 403)
  }
}
