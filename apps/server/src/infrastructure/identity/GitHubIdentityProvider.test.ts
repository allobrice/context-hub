import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'

import { IdentityRejectedError } from '../../application/ports/IdentityProvider.ts'
import {
  GitHubIdentityProvider,
  GitHubUnavailableError,
  type GitHubConfig,
} from './GitHubIdentityProvider.ts'

const CONFIG: GitHubConfig = {
  clientId: 'Iv1.client',
  clientSecret: 'secret',
  org: 'AlloVoisins',
  team: null,
  webUrl: 'https://github.test',
  apiUrl: 'https://api.github.test',
}

interface FakeGitHub {
  readonly provider: GitHubIdentityProvider
  readonly tokenRequests: URLSearchParams[]
  readonly apiRequests: { path: string; authorization: string | undefined }[]
}

/** Faux GitHub servi en process : endpoints OAuth et API REST utilisés par l'adaptateur. */
function fakeGitHub(
  config: GitHubConfig = CONFIG,
  options: { orgState?: string | null; teamState?: string | null; status?: number } = {},
): FakeGitHub {
  const tokenRequests: URLSearchParams[] = []
  const apiRequests: { path: string; authorization: string | undefined }[] = []
  const app = new Hono()
  app.post('/login/oauth/access_token', async (c) => {
    const body = new URLSearchParams(await c.req.text())
    tokenRequests.push(body)
    if (options.status) return c.body(null, options.status as 500)
    if (body.get('code') === 'bad' || body.get('refresh_token') === 'ghr_old') {
      return c.json({ error: 'bad_verification_code' })
    }
    return c.json({ access_token: 'ghu_access', refresh_token: 'ghr_next', expires_in: 28800 })
  })
  app.use('*', async (c, next) => {
    apiRequests.push({ path: c.req.path, authorization: c.req.header('Authorization') })
    if (c.req.header('Authorization') !== 'Bearer ghu_access') return c.json({}, 401)
    return next()
  })
  app.get('/user', (c) => c.json({ id: 42, login: 'Lea-Dev', name: null }))
  app.get('/user/memberships/orgs/:org', (c) =>
    options.orgState === null ? c.json({}, 404) : c.json({ state: options.orgState ?? 'active' }),
  )
  app.get('/orgs/:org/teams/:team/memberships/:user', (c) =>
    options.teamState === null ? c.json({}, 404) : c.json({ state: options.teamState ?? 'active' }),
  )
  const fetchImpl: typeof fetch = (input, init) =>
    Promise.resolve(app.request(new Request(input, init)))
  return { provider: new GitHubIdentityProvider(config, fetchImpl), tokenRequests, apiRequests }
}

describe('GitHubIdentityProvider', () => {
  it('construit l’URL d’autorisation avec state et PKCE S256', () => {
    const url = new URL(
      fakeGitHub().provider.authorizeUrl({
        state: 's',
        codeChallenge: 'c',
        redirectUri: 'https://hub/cb',
      }),
    )
    expect(url.origin + url.pathname).toBe('https://github.test/login/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'Iv1.client',
      state: 's',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      redirect_uri: 'https://hub/cb',
    })
  })

  it('échange le code avec le secret client et le vérificateur PKCE', async () => {
    const github = fakeGitHub()
    const tokens = await github.provider.exchangeCode({
      code: 'ok',
      codeVerifier: 'verifier',
      redirectUri: 'https://hub/cb',
    })
    expect(tokens).toEqual({ accessToken: 'ghu_access', refreshToken: 'ghr_next' })
    expect(Object.fromEntries(github.tokenRequests[0] ?? [])).toMatchObject({
      client_secret: 'secret',
      code_verifier: 'verifier',
    })
  })

  it('traduit un refus de GitHub (200 avec error) en IdentityRejectedError', async () => {
    const { provider } = fakeGitHub()
    await expect(
      provider.exchangeCode({ code: 'bad', codeVerifier: 'v', redirectUri: 'x' }),
    ).rejects.toBeInstanceOf(IdentityRejectedError)
    await expect(provider.refresh('ghr_old')).rejects.toBeInstanceOf(IdentityRejectedError)
  })

  it('distingue une panne de GitHub (5xx) d’un refus', async () => {
    await expect(
      fakeGitHub(CONFIG, { status: 502 }).provider.refresh('ghr_x'),
    ).rejects.toBeInstanceOf(GitHubUnavailableError)
  })

  it('identifie l’utilisateur avec le jeton d’accès, nom par défaut = login', async () => {
    const github = fakeGitHub()
    expect(await github.provider.identify('ghu_access')).toEqual({
      id: 42,
      login: 'Lea-Dev',
      name: 'Lea-Dev',
    })
    expect(github.apiRequests[0]).toEqual({ path: '/user', authorization: 'Bearer ghu_access' })
    await expect(github.provider.identify('ghu_revoked')).rejects.toBeInstanceOf(
      IdentityRejectedError,
    )
  })

  it.each([
    ['membre actif', 'active', true],
    ['invitation en attente', 'pending', false],
    ['hors de l’org', null, false],
  ] as const)('appartenance à l’org : %s', async (_label, orgState, allowed) => {
    expect(await fakeGitHub(CONFIG, { orgState }).provider.isAllowed('ghu_access', 'Lea-Dev')).toBe(
      allowed,
    )
  })

  it('vérifie aussi la team si elle est configurée', async () => {
    const withTeam = { ...CONFIG, team: 'dev' }
    const github = fakeGitHub(withTeam, { teamState: null })
    expect(await github.provider.isAllowed('ghu_access', 'Lea-Dev')).toBe(false)
    expect(github.apiRequests.map((request) => request.path)).toEqual([
      '/user/memberships/orgs/AlloVoisins',
      '/orgs/AlloVoisins/teams/dev/memberships/Lea-Dev',
    ])
    expect(await fakeGitHub(withTeam).provider.isAllowed('ghu_access', 'Lea-Dev')).toBe(true)
  })
})
