/**
 * Support de test : fournisseur d'identité en mémoire (faux GitHub). Chaque code d'autorisation et
 * chaque refresh token désigne un compte ; les refresh tokens sont à usage unique, comme chez GitHub.
 */
import { createHash } from 'node:crypto'

import {
  IdentityRejectedError,
  type ExternalIdentity,
  type IdentityProvider,
  type IdentityTokens,
  type MembershipVerdict,
  type RepoAccessSnapshot,
} from '../application/ports/IdentityProvider.ts'

export interface FakeAccount extends ExternalIdentity {
  /** Membre actif de l'org (modifiable en cours de test). */
  member: boolean
  /** Repos accessibles via l'App (`owner/name`, modifiables en cours de test). */
  repos?: string[]
}

export class FakeIdentityProvider implements IdentityProvider {
  private readonly codes = new Map<string, { account: FakeAccount; challenge: string }>()
  private readonly refreshTokens = new Map<string, FakeAccount>()
  private readonly accessTokens = new Map<string, FakeAccount>()
  private sequence = 0
  /** Simule une panne de GitHub (réseau, 5xx). */
  unavailable = false
  /** Jetons sans refresh token (App sans jetons expirants). */
  withoutRefreshToken = false
  /** Propriétaires où l'App est installée. */
  installationOwners: string[] = ['AlloVoisins']
  /** Simule une panne de la seule lecture des repos. */
  reposUnavailable = false
  readonly authorizeCalls: { state: string; codeChallenge: string; redirectUri: string }[] = []

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    this.authorizeCalls.push(input)
    return `https://github.test/login/oauth/authorize?state=${input.state}`
  }

  /** Code d'autorisation que GitHub renverrait au callback après consentement de `account`. */
  issueCode(account: FakeAccount, codeChallenge = this.lastChallenge()): string {
    this.sequence += 1
    const code = `code-${String(this.sequence)}`
    this.codes.set(code, { account, challenge: codeChallenge })
    return code
  }

  /** Refresh token courant d'un compte (le dernier émis). */
  refreshTokenOf(account: FakeAccount): string | undefined {
    return [...this.refreshTokens].findLast(([, owner]) => owner === account)?.[0]
  }

  exchangeCode(input: { code: string; codeVerifier: string }): Promise<IdentityTokens> {
    this.failIfUnavailable()
    const entry = this.codes.get(input.code)
    this.codes.delete(input.code)
    const challenge = createHash('sha256').update(input.codeVerifier).digest('base64url')
    if (entry?.challenge !== challenge) {
      return Promise.reject(new IdentityRejectedError('bad_verification_code'))
    }
    return Promise.resolve(this.tokensFor(entry.account))
  }

  refresh(refreshToken: string): Promise<IdentityTokens> {
    this.failIfUnavailable()
    const account = this.refreshTokens.get(refreshToken)
    this.refreshTokens.delete(refreshToken)
    if (account === undefined) return Promise.reject(new IdentityRejectedError('bad_refresh_token'))
    return Promise.resolve(this.tokensFor(account))
  }

  identify(accessToken: string): Promise<ExternalIdentity> {
    this.failIfUnavailable()
    const account = this.accessTokens.get(accessToken)
    if (account === undefined) return Promise.reject(new IdentityRejectedError('access_token'))
    return Promise.resolve({ id: account.id, login: account.login, name: account.name })
  }

  isAllowed(accessToken: string): Promise<MembershipVerdict> {
    this.failIfUnavailable()
    const account = this.accessTokens.get(accessToken)
    if (account === undefined) return Promise.reject(new IdentityRejectedError('access_token'))
    return Promise.resolve(
      account.member ? { allowed: true } : { allowed: false, detail: 'org_http_404' },
    )
  }

  listRepoAccess(accessToken: string): Promise<RepoAccessSnapshot> {
    this.failIfUnavailable()
    if (this.reposUnavailable) return Promise.reject(new Error('GitHub injoignable (repos)'))
    const account = this.accessTokens.get(accessToken)
    if (account === undefined) return Promise.reject(new IdentityRejectedError('access_token'))
    return Promise.resolve({
      owners: [...this.installationOwners],
      repos: [...(account.repos ?? [])],
    })
  }

  /** Révoque l'autorisation de l'App par l'utilisateur : ses refresh tokens sont refusés. */
  revokeAuthorization(account: FakeAccount): void {
    for (const [token, owner] of this.refreshTokens) {
      if (owner === account) this.refreshTokens.delete(token)
    }
  }

  private lastChallenge(): string {
    return this.authorizeCalls.at(-1)?.codeChallenge ?? ''
  }

  private tokensFor(account: FakeAccount): IdentityTokens {
    this.sequence += 1
    const accessToken = `ghu_${String(this.sequence)}`
    this.accessTokens.set(accessToken, account)
    if (this.withoutRefreshToken) return { accessToken, refreshToken: null }
    const refreshToken = `ghr_${String(this.sequence)}`
    this.refreshTokens.set(refreshToken, account)
    return { accessToken, refreshToken }
  }

  private failIfUnavailable(): void {
    if (this.unavailable) throw new Error('GitHub injoignable')
  }
}
