import { z } from 'zod'

/**
 * Canal d'authentification : `ui` (session cookie de l'UI, seul autorisé aux actions humaines) ou
 * `agent` (jeton Bearer d'une session Claude Code).
 */
export const AuthChannelSchema = z.enum(['ui', 'agent']).meta({ id: 'AuthChannel' })

/** Utilisateur courant et jeton anti-CSRF à renvoyer en `X-Chub-CSRF` sur les mutations. */
export const AuthMeSchema = z
  .object({
    user: z.object({ id: z.string(), name: z.string() }),
    channel: AuthChannelSchema,
    /** Session cookie seulement ; null pour un jeton Bearer (pas de CSRF possible). */
    csrfToken: z.string().nullable(),
  })
  .meta({ id: 'AuthMe' })
