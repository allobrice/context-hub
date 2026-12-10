import { UNRESTRICTED_REPO_ACCESS, type RepoAccess } from '@context-hub/domain/access/repoAccess.ts'
import type { Brand } from '@context-hub/domain/shared/brand.ts'

/** Identifiant d'un utilisateur (ex. « brice »). C'est aussi le propriétaire d'une portée `personal`. */
export type UserId = Brand<string, 'UserId'>

/** Construit un UserId. Seul point de « cast » du brand. */
export function toUserId(value: string): UserId {
  return value as UserId
}

export interface User {
  readonly id: UserId
  readonly name: string
}

/**
 * Utilisateur authentifié pour qui une lecture est faite. Les portées sont appliquées côté serveur :
 * `personal` n'est visible que de son propriétaire ; `team` le reste de tout utilisateur authentifié
 * (une seule équipe en v1) ; un objet rattaché à un repo (contexte `project`, mission) l'est selon
 * `repoAccess` (règle `canSeeRepo` du domaine).
 */
export interface Viewer {
  readonly userId: UserId
  readonly repoAccess: RepoAccess
}

/** Viewer sans restriction de repo : poste local sans GitHub, CLI, tests. */
export function unrestrictedViewer(userId: UserId): Viewer {
  return { userId, repoAccess: UNRESTRICTED_REPO_ACCESS }
}
