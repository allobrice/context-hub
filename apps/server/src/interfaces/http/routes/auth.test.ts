import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { toUserId } from '../../../application/viewer.ts'
import { FakeIdentityProvider, type FakeAccount } from '../../../test/fakeIdentityProvider.ts'
import { testCipher } from '../../../test/testCipher.ts'
import { TEST_TOKEN } from '../../../test/testDatabase.ts'
import { createTestApp, WEB_ORIGIN, type TestApp } from '../../../test/testApp.ts'

const LEA: FakeAccount = { id: 1001, login: 'lea-dev', name: 'Léa', member: true }

let api: TestApp
let github: FakeIdentityProvider

beforeEach(async () => {
  github = new FakeIdentityProvider()
  api = await createTestApp({
    uiAuth: {
      identity: github,
      cipher: testCipher(),
      githubLinks: new Map([['allobrice', toUserId('brice')]]),
      devLogin: true,
      repoOrg: null,
    },
  })
})

afterEach(() => api.close())

/** `nom=valeur` des cookies posés par la réponse (valeur vide : cookie effacé). */
function cookiesOf(response: Response): Map<string, string> {
  return new Map(
    response.headers.getSetCookie().map((line) => {
      const [pair = ''] = line.split(';')
      const index = pair.indexOf('=')
      return [pair.slice(0, index), pair.slice(index + 1)] as const
    }),
  )
}

function setCookieLine(response: Response, name: string): string {
  return response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)) ?? ''
}

/** Connexion GitHub complète ; renvoie la réponse du callback et le cookie de session. */
async function githubLogin(who: FakeAccount = LEA, returnTo = '/missions') {
  const start = await api.request(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`, {
    token: null,
  })
  const pending = cookiesOf(start).get('mnemo_login') ?? ''
  const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? ''
  const code = github.issueCode(who)
  const callback = await api.request(`/api/auth/callback?code=${code}&state=${state}`, {
    token: null,
    headers: { Cookie: `mnemo_login=${pending}` },
  })
  return { start, callback, session: cookiesOf(callback).get('mnemo_session') ?? '' }
}

async function me(session: string) {
  return api.request('/api/auth/me', {
    token: null,
    headers: { Cookie: `mnemo_session=${session}` },
  })
}

async function csrfTokenOf(session: string): Promise<string> {
  const body = (await (await me(session)).json()) as { csrfToken: string }
  return body.csrfToken
}

describe('connexion GitHub', () => {
  it('redirige vers GitHub avec une connexion en cours en cookie HttpOnly', async () => {
    const { start } = await githubLogin()
    expect(start.status).toBe(302)
    expect(start.headers.get('Location')).toMatch(/^https:\/\/github\.test\//)
    expect(setCookieLine(start, 'mnemo_login')).toMatch(/HttpOnly/i)
    expect(setCookieLine(start, 'mnemo_login')).toMatch(/SameSite=Lax/i)
  })

  it('ouvre une session cookie au retour et renvoie vers la page demandée', async () => {
    const { callback, session } = await githubLogin()
    expect(callback.status).toBe(302)
    expect(callback.headers.get('Location')).toBe('/missions')
    expect(session).not.toBe('')
    const line = setCookieLine(callback, 'mnemo_session')
    expect(line).toMatch(/HttpOnly/i)
    expect(line).toMatch(/Path=\//)
    expect(line).toMatch(/Max-Age=604800/)
    expect(setCookieLine(callback, 'mnemo_login')).toMatch(/Max-Age=0/)
    expect(await (await me(session)).json()).toEqual({
      user: { id: 'lea-dev', name: 'Léa' },
      channel: 'ui',
      csrfToken: expect.any(String) as string,
    })
  })

  it('n’accepte qu’un chemin de retour relatif', async () => {
    const { callback } = await githubLogin(LEA, 'https://evil.example/')
    expect(callback.headers.get('Location')).toBe('/')
  })

  it('renvoie vers la page de connexion avec la raison d’un refus', async () => {
    const { callback } = await githubLogin({ ...LEA, member: false })
    expect(callback.headers.get('Location')).toBe('/login?error=not_member')
    expect(cookiesOf(callback).get('mnemo_session')).toBeUndefined()
  })

  it('refuse un retour sans la connexion en cours (CSRF de connexion)', async () => {
    const start = await api.request('/api/auth/login', { token: null })
    const state = new URL(start.headers.get('Location') ?? '').searchParams.get('state') ?? ''
    const response = await api.request(
      `/api/auth/callback?code=${github.issueCode(LEA)}&state=${state}`,
      {
        token: null,
      },
    )
    expect(response.headers.get('Location')).toBe('/login?error=state_mismatch')
  })

  it('traite un refus de l’utilisateur chez GitHub', async () => {
    const response = await api.request('/api/auth/callback?error=access_denied', { token: null })
    expect(response.headers.get('Location')).toBe('/login?error=code_rejected')
  })
})

describe('session cookie', () => {
  it('authentifie les routes de l’API en canal ui', async () => {
    const { session } = await githubLogin()
    const response = await api.request('/api/contexts', {
      token: null,
      headers: { Cookie: `mnemo_session=${session}` },
    })
    expect(response.status).toBe(200)
  })

  it('refuse un cookie inconnu (401)', async () => {
    expect((await me('inventé')).status).toBe(401)
  })

  it('n’authentifie jamais /mcp par cookie', async () => {
    const { session } = await githubLogin()
    const response = await api.fetch('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Cookie: `mnemo_session=${session}`,
        Origin: WEB_ORIGIN,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    expect(response.status).toBe(401)
  })

  it('donne la priorité au jeton Bearer sur le cookie (canal agent)', async () => {
    const { session } = await githubLogin()
    const response = await api.request('/api/auth/me', {
      channel: 'agent',
      headers: { Cookie: `mnemo_session=${session}` },
    })
    expect(await response.json()).toMatchObject({
      user: { id: 'brice' },
      channel: 'agent',
      csrfToken: null,
    })
    const invalid = await api.request('/api/auth/me', {
      token: 'mnemo_invalide',
      headers: { Cookie: `mnemo_session=${session}` },
    })
    expect(invalid.status).toBe(401)
  })
})

describe('CSRF des mutations par cookie', () => {
  async function logout(session: string, headers: Record<string, string>) {
    return api.request('/api/auth/logout', {
      method: 'POST',
      token: null,
      headers: { Cookie: `mnemo_session=${session}`, ...headers },
    })
  }

  it('accepte une mutation du front avec le jeton CSRF', async () => {
    const { session } = await githubLogin()
    const csrf = await csrfTokenOf(session)
    const response = await logout(session, {
      Origin: WEB_ORIGIN,
      'Sec-Fetch-Site': 'same-origin',
      'X-Mnemo-CSRF': csrf,
    })
    expect(response.status).toBe(204)
    expect(setCookieLine(response, 'mnemo_session')).toMatch(/Max-Age=0/)
    expect((await me(session)).status).toBe(401)
  })

  it.each([
    ['sans Origin', (csrf: string) => ({ 'X-Mnemo-CSRF': csrf })],
    [
      'Origin étrangère',
      (csrf: string) => ({ Origin: 'https://evil.example', 'X-Mnemo-CSRF': csrf }),
    ],
    [
      'requête cross-site',
      (csrf: string) => ({
        Origin: WEB_ORIGIN,
        'Sec-Fetch-Site': 'cross-site',
        'X-Mnemo-CSRF': csrf,
      }),
    ],
    ['sans jeton CSRF', () => ({ Origin: WEB_ORIGIN })],
    ['jeton CSRF faux', () => ({ Origin: WEB_ORIGIN, 'X-Mnemo-CSRF': 'faux' })],
  ])('refuse une mutation %s (403)', async (_label, headers) => {
    const { session } = await githubLogin()
    const response = await logout(session, headers(await csrfTokenOf(session)))
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN_ORIGIN' })
    expect((await me(session)).status).toBe(200)
  })

  it('n’exige pas de jeton CSRF d’un client Bearer', async () => {
    const response = await api.request('/api/auth/logout', { method: 'POST' })
    expect(response.status).toBe(204)
  })
})

it('annonce les moyens de connexion sans authentification', async () => {
  const response = await api.request('/api/auth/providers', { token: null })
  expect(await response.json()).toEqual({ github: true, devLogin: true })
})

describe('connexion de dev', () => {
  async function devLogin(body: unknown, origin = WEB_ORIGIN) {
    return api.request('/api/auth/dev-login', {
      method: 'POST',
      token: null,
      body,
      headers: { Origin: origin },
    })
  }

  it('ouvre une session pour un compte existant', async () => {
    const response = await devLogin({ userId: 'camille' })
    expect(response.status).toBe(204)
    const session = cookiesOf(response).get('mnemo_session') ?? ''
    expect(await (await me(session)).json()).toMatchObject({
      user: { id: 'camille' },
      channel: 'ui',
    })
  })

  it('refuse un compte inconnu, un corps invalide ou une autre origine', async () => {
    expect((await devLogin({ userId: 'inconnu' })).status).toBe(401)
    expect((await devLogin({})).status).toBe(400)
    expect((await devLogin({ userId: 'camille' }, 'https://evil.example')).status).toBe(403)
  })

  it('n’existe pas si elle n’est pas activée', async () => {
    const plain = await createTestApp()
    try {
      const response = await plain.request('/api/auth/dev-login', {
        method: 'POST',
        token: null,
        body: { userId: 'brice' },
        headers: { Origin: WEB_ORIGIN },
      })
      expect(response.status).toBe(404)
      const providers = await plain.request('/api/auth/providers', { token: null })
      expect(await providers.json()).toEqual({ github: false, devLogin: false })
      const login = await plain.request('/api/auth/login', { token: null })
      expect(login.headers.get('Location')).toBe('/login?error=unavailable')
    } finally {
      await plain.close()
    }
  })
})

it('le jeton Bearer de test reste valable à côté des sessions', async () => {
  expect((await api.request('/api/auth/me', { token: TEST_TOKEN })).status).toBe(200)
})
