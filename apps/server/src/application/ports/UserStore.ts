import type { User, UserId } from '../viewer.ts'

export interface NewApiToken {
  readonly userId: UserId
  /** sha-256 hexadécimal du jeton : le jeton lui-même n'est jamais stocké. */
  readonly tokenHash: string
  readonly label: string
  readonly at: Date
  /** Fin de validité ; absent ou null : sans expiration. */
  readonly expiresAt?: Date | null
}

export interface UserStore {
  /**
   * Utilisateur porteur du jeton dont c'est le hash, ou null si le jeton est inconnu, révoqué ou
   * expiré à `at`, ou si l'utilisateur est désactivé ; met à jour `last_used_at`.
   */
  authenticate(tokenHash: string, at: Date): Promise<User | null>
  createToken(token: NewApiToken): Promise<void>
}
