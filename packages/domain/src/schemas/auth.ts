import { z } from 'zod'

/**
 * Canal d'authentification : `ui` (session cookie de l'UI, seul autorisé aux actions humaines) ou
 * `agent` (jeton Bearer d'une session Claude Code).
 */
export const AuthChannelSchema = z.enum(['ui', 'agent']).meta({ id: 'AuthChannel' })

/** Utilisateur courant et jeton anti-CSRF à renvoyer en `X-Mnemo-CSRF` sur les mutations. */
export const AuthMeSchema = z
  .object({
    user: z.object({ id: z.string(), name: z.string() }),
    channel: AuthChannelSchema,
    /** Session cookie seulement ; null pour un jeton Bearer (pas de CSRF possible). */
    csrfToken: z.string().nullable(),
  })
  .meta({ id: 'AuthMe' })

/** Moyens de connexion offerts par le serveur (écran de connexion de l'UI). */
export const AuthProvidersSchema = z
  .object({
    /** Connexion par la GitHub App de l'org. */
    github: z.boolean(),
    /** Connexion de dev sans GitHub (front en http loopback seulement). */
    devLogin: z.boolean(),
  })
  .meta({ id: 'AuthProviders' })

export const DevLoginInputSchema = z
  .object({ userId: z.string().min(1).max(100) })
  .meta({ id: 'DevLoginInput' })
