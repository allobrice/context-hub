import type { User, UserId } from '../viewer.ts'

export interface NewUiSession {
  /** sha-256 hexadécimal de l'identifiant porté par le cookie : l'identifiant n'est jamais stocké. */
  readonly idHash: string
  readonly userId: UserId
  readonly csrfToken: string
  readonly at: Date
  readonly idleExpiresAt: Date
  readonly absoluteExpiresAt: Date
  readonly userAgent: string | null
  readonly ip: string | null
}

export interface UiSessionRecord {
  readonly user: User
  readonly csrfToken: string
  readonly lastSeenAt: Date
  readonly absoluteExpiresAt: Date
}

export interface UiSessionStore {
  create(session: NewUiSession): Promise<void>
  /** Session non expirée à `at` d'un utilisateur actif, ou null. */
  find(idHash: string, at: Date): Promise<UiSessionRecord | null>
  /** Note l'activité et repousse l'expiration d'inactivité. */
  touch(idHash: string, at: Date, idleExpiresAt: Date): Promise<void>
  delete(idHash: string): Promise<void>
  deleteForUser(userId: UserId): Promise<number>
  /** Sessions expirées à `at` ; renvoie le nombre supprimé. */
  deleteExpired(at: Date): Promise<number>
  /**
   * Sessions des utilisateurs GitHub dont l'appartenance n'a pas été vérifiée depuis `checkedBefore`
   * (fournisseur injoignable, pas de refresh token) : reconnexion exigée.
   */
  deleteForUncheckedUsers(checkedBefore: Date): Promise<number>
}
