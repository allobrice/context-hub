import {
  REPO_ACCESS_STALE_MS,
  restrictedRepoAccess,
  UNRESTRICTED_REPO_ACCESS,
} from '@context-hub/domain/access/repoAccess.ts'

import type { Clock } from '../ports/Clock.ts'
import type { IdentityProvider } from '../ports/IdentityProvider.ts'
import type { Logger } from '../ports/Logger.ts'
import type { UserStore } from '../ports/UserStore.ts'
import type { UserId, Viewer } from '../viewer.ts'

export interface RepoAccessDependencies {
  readonly users: Pick<UserStore, 'findRepoAccess' | 'recordRepoAccess'>
  readonly clock: Clock
  readonly logger: Logger
  /** Org GitHub de l'instance : toujours vérifiable. null : pas de GitHub, aucune restriction. */
  readonly org: string | null
}

/**
 * Accès repo d'un utilisateur (PR 9) : lu chez GitHub au login et à la revérification horaire,
 * appliqué à chaque requête. Fail closed : sans lecture depuis plus de 24 h (ou jamais), aucun repo
 * vérifiable n'est accessible ; l'org de l'instance est toujours tenue pour vérifiable.
 */
export class RepoAccessPolicy {
  constructor(private readonly deps: RepoAccessDependencies) {}

  async viewerFor(userId: UserId): Promise<Viewer> {
    const { org } = this.deps
    if (org === null) return { userId, repoAccess: UNRESTRICTED_REPO_ACCESS }
    const stored = await this.deps.users.findRepoAccess(userId)
    const now = this.deps.clock.now().getTime()
    const fresh =
      stored.checkedAt !== null && now - stored.checkedAt.getTime() < REPO_ACCESS_STALE_MS
    return {
      userId,
      repoAccess: restrictedRepoAccess(fresh ? stored.repos : [], [org, ...stored.owners]),
    }
  }

  /**
   * Relit les repos accessibles avec un jeton d'accès frais. Un échec est journalisé sans être
   * propagé : l'accès précédent reste en place jusqu'à son expiration (24 h).
   */
  async refresh(identity: IdentityProvider, userId: UserId, accessToken: string): Promise<boolean> {
    try {
      const snapshot = await identity.listRepoAccess(accessToken)
      await this.deps.users.recordRepoAccess(userId, snapshot, this.deps.clock.now())
      return true
    } catch (error) {
      this.deps.logger.error('auth.repo_access_failed', {
        userId,
        error: error instanceof Error ? error.name : 'unknown',
      })
      return false
    }
  }
}
