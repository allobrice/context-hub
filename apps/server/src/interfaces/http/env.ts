import type { AuthChannel } from '../../application/auth/channel.ts'
import type { User, Viewer } from '../../application/viewer.ts'

/** Variables de contexte Hono posées par les middlewares. */
export interface AppEnv {
  Variables: {
    requestId: string
    /** Utilisateur authentifié : absent seulement sur les routes publiques (/api/health, connexion). */
    user: User
    viewer: Viewer
    /** Canal d'authentification : `agent` (jeton Bearer) ou `ui` (session cookie de l'UI). */
    channel: AuthChannel
    /** Jeton anti-CSRF de la session cookie ; null pour un jeton Bearer. */
    csrfToken: string | null
  }
}
