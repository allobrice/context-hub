import type { ExternalIdentity } from './IdentityProvider.ts'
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

export interface UserAccount {
  readonly user: User
  readonly githubId: number | null
  readonly disabled: boolean
}

/** Connexion GitHub réussie (appartenance vérifiée) : identité et refresh token chiffré. */
export interface GitHubLogin {
  readonly identity: ExternalIdentity
  readonly refreshTokenEnc: string | null
  readonly at: Date
}

export interface MembershipCheck {
  readonly userId: UserId
  readonly refreshTokenEnc: string
}

/** Accès repo enregistré d'un utilisateur (minuscules), et date de sa dernière lecture. */
export interface StoredRepoAccess {
  readonly owners: readonly string[]
  readonly repos: readonly string[]
  /** null : jamais lu. */
  readonly checkedAt: Date | null
}

export interface UserStore {
  /**
   * Utilisateur porteur du jeton dont c'est le hash, ou null si le jeton est inconnu, révoqué ou
   * expiré à `at`, ou si l'utilisateur est désactivé ; met à jour `last_used_at`.
   */
  authenticate(tokenHash: string, at: Date): Promise<User | null>
  createToken(token: NewApiToken): Promise<void>
  find(userId: UserId): Promise<UserAccount | null>
  findByGitHubId(githubId: number): Promise<UserAccount | null>
  /**
   * Enregistre une connexion GitHub sur `userId` : crée le compte s'il n'existe pas, sinon met à jour
   * login, refresh token et date de vérification, et réactive le compte. `false` (conflit) si le
   * compte existe déjà avec une autre identité GitHub, ou s'il existe sans identité et que
   * `linkExisting` est faux : jamais de rattachement implicite par homonymie.
   */
  recordGitHubLogin(userId: UserId, login: GitHubLogin, linkExisting: boolean): Promise<boolean>
  /** Utilisateurs actifs à revérifier : rattachés à GitHub, avec refresh token, vérifiés avant `before`. */
  listMembershipChecks(before: Date): Promise<readonly MembershipCheck[]>
  recordMembership(userId: UserId, refreshTokenEnc: string | null, at: Date): Promise<void>
  /** Remplace en bloc les repos accessibles et les propriétaires vérifiables (mis en minuscules). */
  recordRepoAccess(
    userId: UserId,
    access: { readonly owners: readonly string[]; readonly repos: readonly string[] },
    at: Date,
  ): Promise<void>
  findRepoAccess(userId: UserId): Promise<StoredRepoAccess>
  /** Désactive le compte : ses sessions et ses jetons sont refusés. */
  disable(userId: UserId, at: Date): Promise<void>
}
