/**
 * Jetons d'agent (sessions Claude Code) gérés en libre-service depuis l'UI. Le jeton lui-même n'est
 * affiché qu'une fois, à l'émission : seules ces métadonnées sont relues ensuite.
 */

/** Durées de validité proposées, en jours ; `null` : sans expiration. Défaut : 90 jours. */
export const API_TOKEN_LIFETIMES = [30, 90, 365, null] as const
export type ApiTokenLifetime = (typeof API_TOKEN_LIFETIMES)[number]
export const DEFAULT_API_TOKEN_LIFETIME: ApiTokenLifetime = 90

export const API_TOKEN_LABEL_MAX_LENGTH = 100

export type ApiTokenStatus = 'active' | 'expired' | 'revoked'

export interface ApiToken {
  /** Identifiant public : lister, révoquer. Jamais le jeton ni son hash. */
  readonly id: string
  readonly label: string
  readonly createdAt: string
  readonly lastUsedAt: string | null
  readonly expiresAt: string | null
  readonly revokedAt: string | null
}

/** Statut à `now` : la révocation l'emporte sur l'expiration. */
export function apiTokenStatus(token: ApiToken, now: Date): ApiTokenStatus {
  if (token.revokedAt !== null) return 'revoked'
  if (token.expiresAt !== null && Date.parse(token.expiresAt) <= now.getTime()) return 'expired'
  return 'active'
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Fin de validité d'un jeton émis à `at`, ou null sans expiration. */
export function apiTokenExpiry(at: Date, lifetime: ApiTokenLifetime): Date | null {
  return lifetime === null ? null : new Date(at.getTime() + lifetime * DAY_MS)
}
