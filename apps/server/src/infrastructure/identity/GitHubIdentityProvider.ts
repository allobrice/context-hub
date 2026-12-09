import { z } from 'zod'

import {
  IdentityRejectedError,
  type ExternalIdentity,
  type IdentityProvider,
  type IdentityTokens,
} from '../../application/ports/IdentityProvider.ts'

export interface GitHubConfig {
  readonly clientId: string
  readonly clientSecret: string
  /** Org dont il faut être membre actif (ex. `AlloVoisins`). */
  readonly org: string
  /** Team de l'org (slug) à laquelle restreindre l'accès ; null : toute l'org. */
  readonly team: string | null
  /** `https://github.com` (ou GitHub Enterprise) : autorisation et échange de jetons. */
  readonly webUrl: string
  /** `https://api.github.com` : API REST. */
  readonly apiUrl: string
}

const REQUEST_TIMEOUT_MS = 10_000
const API_VERSION = '2022-11-28'

const TokenResponseSchema = z.union([
  z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
  }),
  z.object({ error: z.string() }),
])

const UserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
})

const MembershipSchema = z.object({ state: z.string() })

/** Échec inattendu de GitHub (5xx, réponse illisible, réseau) : à distinguer d'un refus. */
export class GitHubUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitHubUnavailableError'
  }
}

/**
 * Connexion par une GitHub App (jetons utilisateur expirants : accès 8 h, refresh token à usage
 * unique). Permissions attendues de l'App : Metadata et Members en lecture seule.
 */
export class GitHubIdentityProvider implements IdentityProvider {
  constructor(
    private readonly config: GitHubConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const url = new URL('/login/oauth/authorize', this.config.webUrl)
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: input.redirectUri,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      allow_signup: 'false',
    }).toString()
    return url.toString()
  }

  exchangeCode(input: {
    code: string
    codeVerifier: string
    redirectUri: string
  }): Promise<IdentityTokens> {
    return this.token({
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    })
  }

  refresh(refreshToken: string): Promise<IdentityTokens> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken })
  }

  async identify(accessToken: string): Promise<ExternalIdentity> {
    const response = await this.api(accessToken, '/user')
    if (response.status === 401) throw new IdentityRejectedError('access_token')
    const user = UserSchema.parse(await this.json(response))
    return { id: user.id, login: user.login, name: user.name ?? user.login }
  }

  async isAllowed(accessToken: string, login: string): Promise<boolean> {
    const org = encodeURIComponent(this.config.org)
    if (!(await this.activeMembership(accessToken, `/user/memberships/orgs/${org}`))) return false
    if (this.config.team === null) return true
    const team = encodeURIComponent(this.config.team)
    const user = encodeURIComponent(login)
    return this.activeMembership(accessToken, `/orgs/${org}/teams/${team}/memberships/${user}`)
  }

  private async activeMembership(accessToken: string, path: string): Promise<boolean> {
    const response = await this.api(accessToken, path)
    if (response.status === 401) throw new IdentityRejectedError('access_token')
    if (response.status === 403 || response.status === 404) return false
    return MembershipSchema.parse(await this.json(response)).state === 'active'
  }

  private async token(params: Record<string, string>): Promise<IdentityTokens> {
    const response = await this.request(new URL('/login/oauth/access_token', this.config.webUrl), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        ...params,
      }).toString(),
    })
    const body = TokenResponseSchema.parse(await this.json(response))
    // GitHub répond 200 avec `error` (bad_verification_code, bad_refresh_token…) : un refus.
    if ('error' in body) throw new IdentityRejectedError(body.error)
    return { accessToken: body.access_token, refreshToken: body.refresh_token ?? null }
  }

  private api(accessToken: string, path: string): Promise<Response> {
    return this.request(new URL(path, this.config.apiUrl), {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'X-GitHub-Api-Version': API_VERSION,
        'User-Agent': 'context-hub',
      },
    })
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch {
      throw new GitHubUnavailableError(`GitHub injoignable (${url.host})`)
    }
  }

  private async json(response: Response): Promise<unknown> {
    if (response.status >= 500) throw new GitHubUnavailableError(`GitHub : ${response.status}`)
    try {
      return await response.json()
    } catch {
      throw new GitHubUnavailableError(`GitHub : réponse illisible (${response.status})`)
    }
  }
}
