import type { Clock } from '../ports/Clock.ts'
import type { UserStore } from '../ports/UserStore.ts'
import { unrestrictedViewer, type User, type UserId, type Viewer } from '../viewer.ts'
import type { RepoAccessPolicy } from './RepoAccessPolicy.ts'
import { hashApiToken } from './apiToken.ts'

/** Authentifie un jeton Bearer : il est comparé à son hash sha-256 en base, jamais stocké en clair. */
export class AuthService {
  constructor(
    private readonly users: Pick<UserStore, 'authenticate'>,
    private readonly clock: Clock,
    /** null : aucune restriction de repo (pas de GitHub configuré). */
    private readonly repoAccess: Pick<RepoAccessPolicy, 'viewerFor'> | null = null,
  ) {}

  /** Viewer de la requête : identité et accès repo (canaux `ui` et `agent`). */
  viewerFor(userId: UserId): Promise<Viewer> {
    return this.repoAccess === null
      ? Promise.resolve(unrestrictedViewer(userId))
      : this.repoAccess.viewerFor(userId)
  }

  authenticate(token: string): Promise<User | null> {
    return this.users.authenticate(hashApiToken(token), this.clock.now())
  }
}
