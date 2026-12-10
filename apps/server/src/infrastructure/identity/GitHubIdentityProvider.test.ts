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
  // Deux installations ; 150 repos dans celle de l'org (deux pages de 100), un chez allobrice.
  const orgRepos = Array.from({ length: 150 }, (_, index) => ({
    full_name: `AlloVoisins/repo-${String(index)}`,
  }))
  const page = <T>(items: readonly T[], query: (key: string) => string | undefined) => {
    const size = Number(query('per_page') ?? '30')
    const number = Number(query('page') ?? '1')
    return items.slice((number - 1) * size, number * size)
  }
  app.get('/user/installations', (c) =>
    c.json({
      total_count: 2,
      installations: page(
        [
          { id: 1, account: { login: 'AlloVoisins' } },
          { id: 2, account: { login: 'allobrice' } },
        ],
        (key) => c.req.query(key),
      ),
    }),
  )
  app.get('/user/installations/:id/repositories', (c) => {
    const all = c.req.param('id') === '1' ? orgRepos : [{ full_name: 'allobrice/context-hub' }]
    return c.json({ total_count: all.length, repositories: page(all, (key) => c.req.query(key)) })
  })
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
    ['membre actif', 'active', { allowed: true }],
    ['invitation en attente', 'pending', { allowed: false, detail: 'org_state_pending' }],
    ['hors de l’org (ou App non installée)', null, { allowed: false, detail: 'org_http_404' }],
  ] as const)('appartenance à l’org : %s', async (_label, orgState, verdict) => {
    expect(
      await fakeGitHub(CONFIG, { orgState }).provider.isAllowed('ghu_access', 'Lea-Dev'),
    ).toEqual(verdict)
  })

  it('vérifie aussi la team si elle est configurée', async () => {
    const withTeam = { ...CONFIG, team: 'dev' }
    const github = fakeGitHub(withTeam, { teamState: null })
    expect(await github.provider.isAllowed('ghu_access', 'Lea-Dev')).toEqual({
      allowed: false,
      detail: 'team_http_404',
    })
    expect(github.apiRequests.map((request) => request.path)).toEqual([
      '/user/memberships/orgs/AlloVoisins',
      '/orgs/AlloVoisins/teams/dev/memberships/Lea-Dev',
    ])
    expect(await fakeGitHub(withTeam).provider.isAllowed('ghu_access', 'Lea-Dev')).toEqual({
      allowed: true,
    })
  })

  it('liste les repos accessibles de toutes les installations, pages comprises', async () => {
    const github = fakeGitHub()
    const access = await github.provider.listRepoAccess('ghu_access')
    expect(access.owners).toEqual(['AlloVoisins', 'allobrice'])
    expect(access.repos).toHaveLength(151)
    expect(access.repos).toContain('AlloVoisins/repo-149')
    expect(access.repos).toContain('allobrice/context-hub')
    expect(
      github.apiRequests.filter((request) => request.path === '/user/installations/1/repositories'),
    ).toHaveLength(2)
    await expect(github.provider.listRepoAccess('ghu_other')).rejects.toBeInstanceOf(
      IdentityRejectedError,
    )
  })
})
