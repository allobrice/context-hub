import type { ApiToken } from '@context-hub/domain/tokens/apiTokens.ts'

import type { UserId } from '../viewer.ts'
import type { NewApiToken } from './UserStore.ts'

/** Jetons d'agent d'un utilisateur (libre-service de l'UI). */
export interface ApiTokenStore {
  /** Enregistre le jeton (son hash seulement) et renvoie ses métadonnées. */
  issue(token: NewApiToken): Promise<ApiToken>
  /** Jetons de l'utilisateur, du plus récent au plus ancien, révoqués compris. */
  listForUser(userId: UserId): Promise<readonly ApiToken[]>
  /**
   * Révoque le jeton `id` de l'utilisateur (sans effet s'il l'est déjà) ; null s'il n'existe pas ou
   * appartient à un autre utilisateur.
   */
  revoke(userId: UserId, id: string, at: Date): Promise<ApiToken | null>
}
