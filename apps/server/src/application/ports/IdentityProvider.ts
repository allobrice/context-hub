/**
 * Fournisseur d'identité de l'UI (GitHub App de l'org en v1). Le serveur est un client OAuth
 * confidentiel : il échange le code contre des jetons, vérifie l'identité et l'appartenance à l'org,
 * puis rafraîchit cette appartenance périodiquement avec le refresh token.
 */
export interface IdentityTokens {
  readonly accessToken: string
  /** null si l'App n'a pas les jetons expirants : l'appartenance ne pourra pas être revérifiée. */
  readonly refreshToken: string | null
}

export interface ExternalIdentity {
  /** Identifiant numérique stable chez le fournisseur (le login peut changer). */
  readonly id: number
  readonly login: string
  readonly name: string
}

/** Repos accessibles à l'utilisateur, tels que l'App les voit (installations). */
export interface RepoAccessSnapshot {
  /** Propriétaires où l'App est installée : l'accès à leurs repos est vérifiable. */
  readonly owners: readonly string[]
  /** Repos accessibles (`owner/name`) parmi ceux de ces installations. */
  readonly repos: readonly string[]
}

/**
 * Verdict d'appartenance. Un refus porte `detail`, la réponse du fournisseur sans aucun jeton
 * (ex. `org_http_404`, `org_state_pending`, `team_http_404`), pour diagnostiquer dans les journaux.
 */
export type MembershipVerdict =
  { readonly allowed: true } | { readonly allowed: false; readonly detail: string }

/** Le fournisseur refuse un code ou un refresh token (expiré, révoqué, autorisation retirée). */
export class IdentityRejectedError extends Error {
  constructor(readonly reason: string) {
    super(`Identité refusée par le fournisseur : ${reason}`)
    this.name = 'IdentityRejectedError'
  }
}

export interface IdentityProvider {
  authorizeUrl(input: {
    readonly state: string
    readonly codeChallenge: string
    readonly redirectUri: string
  }): string
  /** @throws IdentityRejectedError si le code est refusé */
  exchangeCode(input: {
    readonly code: string
    readonly codeVerifier: string
    readonly redirectUri: string
  }): Promise<IdentityTokens>
  /** Nouveau couple de jetons (le refresh token est à usage unique). @throws IdentityRejectedError */
  refresh(refreshToken: string): Promise<IdentityTokens>
  /** @throws IdentityRejectedError si le jeton d'accès est refusé */
  identify(accessToken: string): Promise<ExternalIdentity>
  /** Membre actif de l'org (et de la team si elle est configurée). @throws IdentityRejectedError */
  isAllowed(accessToken: string, login: string): Promise<MembershipVerdict>
  /** Repos accessibles à l'utilisateur via les installations de l'App. @throws IdentityRejectedError */
  listRepoAccess(accessToken: string): Promise<RepoAccessSnapshot>
}
