import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { captureLogger } from '../../test/testApp.ts'
import { cipherWith, testCipher } from '../../test/testCipher.ts'
import { createTestDatabase, TEST_TOKEN, type TestDatabase } from '../../test/testDatabase.ts'
import { FakeIdentityProvider, type FakeAccount } from '../../test/fakeIdentityProvider.ts'
import { ManualClock } from '../../test/manualClock.ts'
import { AuthService } from './AuthService.ts'
import { RepoAccessPolicy } from './RepoAccessPolicy.ts'
import {
  LoginRefusedError,
  SESSION_IDLE_MS,
  UiAuthService,
  type PendingLogin,
} from './UiAuthService.ts'
import { toUserId } from '../viewer.ts'

const REDIRECT = 'http://localhost:5173/api/auth/callback'
const META = { userAgent: 'vitest', ip: null }
const HOUR = 60 * 60 * 1000

let database: TestDatabase
let clock: ManualClock
let github: FakeIdentityProvider
let service: UiAuthService

function account(overrides: Partial<FakeAccount> = {}): FakeAccount {
  return { id: 1001, login: 'Lea-Dev', name: 'Léa', member: true, ...overrides }
}

function createService(overrides: Partial<ConstructorParameters<typeof UiAuthService>[0]> = {}) {
  return new UiAuthService({
    users: database.users,
    sessions: database.uiSessions,
    clock,
    logger: captureLogger().logger,
    identity: github,
    cipher: testCipher(),
    githubLinks: new Map([['allobrice', toUserId('brice')]]),
    devLogin: false,
    repoAccess: null,
    ...overrides,
  })
}

/** Aller-retour complet : démarrage, consentement de `who` chez le faux GitHub, retour. */
async function login(who: FakeAccount, returnTo?: string) {
  const { pending } = service.startLogin(returnTo, REDIRECT)
  const code = github.issueCode(who)
  return service.completeLogin({
    code,
    state: pending.state,
    pending,
    redirectUri: REDIRECT,
    meta: META,
  })
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    if (error instanceof LoginRefusedError) return error.reason
    throw error
  }
  throw new Error('connexion acceptée')
}

beforeEach(async () => {
  clock = new ManualClock('2026-12-09T10:00:00Z')
  database = await createTestDatabase({ clock })
  github = new FakeIdentityProvider()
  service = createService()
})

afterEach(() => database.close())

describe('UiAuthService : connexion GitHub', () => {
  it('démarre par une URL d’autorisation avec state et défi PKCE, retour assaini', () => {
    const { url, pending } = service.startLogin('//evil.example/x', REDIRECT)
    expect(url).toContain(pending.state)
    expect(pending.returnTo).toBe('/')
    expect(github.authorizeCalls[0]?.codeChallenge).not.toBe(pending.codeVerifier)
    expect(github.authorizeCalls[0]?.redirectUri).toBe(REDIRECT)
  })

  it('crée le compte d’un nouveau membre de l’org, identifié par son login en minuscules', async () => {
    const { session, returnTo } = await login(account(), '/missions')
    expect(returnTo).toBe('/missions')
    const authenticated = await service.authenticate(session.id)
    expect(authenticated?.user).toEqual({ id: 'lea-dev', name: 'Léa' })
    expect(authenticated?.csrfToken).toMatch(/^[\w-]{43}$/)
  })

  it('rattache un compte existant déclaré dans les liens', async () => {
    const { session } = await login(account({ id: 7, login: 'AlloBrice', name: 'B. GitHub' }))
    expect((await service.authenticate(session.id))?.user).toEqual({ id: 'brice', name: 'Brice' })
    expect(await database.users.findByGitHubId(7)).toMatchObject({ user: { id: 'brice' } })
  })

  it('ne rattache jamais un compte existant par homonymie', async () => {
    expect(await refusal(login(account({ id: 8, login: 'camille' })))).toBe('account_conflict')
    expect((await database.users.find(toUserId('camille')))?.githubId).toBeNull()
  })

  it('retrouve un compte par son identifiant GitHub, même si le login a changé', async () => {
    await login(account({ id: 9, login: 'old-login' }))
    const { session } = await login(account({ id: 9, login: 'new-login' }))
    expect((await service.authenticate(session.id))?.user.id).toBe('old-login')
  })

  it('refuse un non-membre de l’org, avec la réponse de GitHub dans le journal', async () => {
    const { logger, logs } = captureLogger()
    service = createService({ logger })
    expect(await refusal(login(account({ member: false })))).toBe('not_member')
    expect(await database.users.find(toUserId('lea-dev'))).toBeNull()
    expect(logs.find((log) => log.event === 'auth.login_refused')?.fields).toEqual({
      reason: 'not_member',
      login: 'Lea-Dev',
      detail: 'org_http_404',
    })
  })

  it('refuse un state différent ou une connexion en cours absente', async () => {
    const { pending } = service.startLogin('/', REDIRECT)
    const code = github.issueCode(account())
    const base = { code, redirectUri: REDIRECT, meta: META }
    expect(await refusal(service.completeLogin({ ...base, state: 'autre', pending }))).toBe(
      'state_mismatch',
    )
    expect(
      await refusal(service.completeLogin({ ...base, state: pending.state, pending: null })),
    ).toBe('state_mismatch')
  })

  it('refuse un code inconnu ou un vérificateur PKCE différent', async () => {
    const { pending } = service.startLogin('/', REDIRECT)
    const code = github.issueCode(account())
    const forged: PendingLogin = { ...pending, codeVerifier: 'autre-verificateur' }
    expect(
      await refusal(
        service.completeLogin({
          code,
          state: pending.state,
          pending: forged,
          redirectUri: REDIRECT,
          meta: META,
        }),
      ),
    ).toBe('code_rejected')
  })

  it('signale une panne de GitHub sans créer de compte', async () => {
    const { pending } = service.startLogin('/', REDIRECT)
    const code = github.issueCode(account())
    github.unavailable = true
    expect(
      await refusal(
        service.completeLogin({
          code,
          state: pending.state,
          pending,
          redirectUri: REDIRECT,
          meta: META,
        }),
      ),
    ).toBe('provider_error')
  })

  it('stocke le refresh token chiffré, jamais en clair', async () => {
    const who = account()
    await login(who)
    const plain = github.refreshTokenOf(who)
    const rows = await database.client.query<{ enc: string }>(
      `SELECT github_refresh_token_enc AS enc FROM users WHERE id = 'lea-dev'`,
    )
    expect(plain).toBeDefined()
    expect(rows.rows[0]?.enc).toMatch(/^v1\./)
    expect(JSON.stringify(rows.rows)).not.toContain(plain)
  })

  it('refuse la connexion GitHub si elle n’est pas configurée', () => {
    const disabled = createService({ identity: null, cipher: null })
    expect(disabled.githubEnabled).toBe(false)
    expect(() => disabled.startLogin('/', REDIRECT)).toThrow(LoginRefusedError)
  })
})

describe('UiAuthService : session', () => {
  it('prolonge l’inactivité au plus une fois toutes les 5 minutes', async () => {
    const { session } = await login(account())
    clock.advance(SESSION_IDLE_MS - 60_000)
    expect(await service.authenticate(session.id)).not.toBeNull()
    clock.advance(SESSION_IDLE_MS - 60_000)
    expect(await service.authenticate(session.id)).not.toBeNull()
  })

  it('expire après 8 h d’inactivité', async () => {
    const { session } = await login(account())
    clock.advance(SESSION_IDLE_MS)
    expect(await service.authenticate(session.id)).toBeNull()
  })

  it('expire au plus tard 7 jours après la connexion, même active', async () => {
    const { session } = await login(account())
    for (let hours = 0; hours < 7 * 24; hours += 4) {
      clock.advance(4 * HOUR)
      await service.authenticate(session.id)
    }
    expect(await service.authenticate(session.id)).toBeNull()
  })

  it('ne connaît pas un identifiant de session inventé, et ne stocke que son hash', async () => {
    const { session } = await login(account())
    expect(await service.authenticate('inventé')).toBeNull()
    const rows = await database.client.query('SELECT * FROM ui_sessions')
    expect(JSON.stringify(rows.rows)).not.toContain(session.id)
  })

  it('ferme la session à la déconnexion', async () => {
    const { session } = await login(account())
    await service.logout(session.id)
    expect(await service.authenticate(session.id)).toBeNull()
  })
})

describe('UiAuthService : connexion de dev', () => {
  it('est refusée si elle n’est pas activée', async () => {
    expect(await refusal(service.devLoginAs(toUserId('brice'), META))).toBe('unavailable')
  })

  it('ouvre une session pour un compte existant, jamais pour un inconnu', async () => {
    const dev = createService({ devLogin: true })
    const session = await dev.devLoginAs(toUserId('brice'), META)
    expect((await dev.authenticate(session.id))?.user.id).toBe('brice')
    expect(await refusal(dev.devLoginAs(toUserId('inconnu'), META))).toBe('account_conflict')
  })
})

describe('UiAuthService : maintenance', () => {
  const bearer = () => new AuthService(database.users, clock).authenticate(TEST_TOKEN)

  it('confirme un membre et fait tourner son refresh token', async () => {
    const who = account({ login: 'allobrice', id: 7 })
    await login(who)
    const before = github.refreshTokenOf(who)
    clock.advance(HOUR + 1)
    expect(await service.maintain()).toMatchObject({ confirmed: 1, revoked: 0, failed: 0 })
    expect(github.refreshTokenOf(who)).not.toBe(before)
    clock.advance(HOUR + 1)
    expect(await service.maintain()).toMatchObject({ confirmed: 1 })
  })

  it('rotation de la clé : l’ancienne déchiffre encore, la vérification rechiffre avec la nouvelle', async () => {
    const oldKey = Buffer.alloc(32, 1)
    const newKey = Buffer.alloc(32, 2)
    service = createService({ cipher: cipherWith(oldKey) })
    await login(account({ login: 'allobrice', id: 7 }))

    // Nouvelle clé seule : le refresh token stocké est illisible, l’échec n’est pas une révocation.
    clock.advance(HOUR + 1)
    service = createService({ cipher: cipherWith(newKey) })
    expect(await service.maintain()).toMatchObject({ confirmed: 0, failed: 1, revoked: 0 })

    // Pendant la rotation : nouvelle clé + ancienne en lecture.
    service = createService({ cipher: cipherWith(newKey, [oldKey]) })
    expect(await service.maintain()).toMatchObject({ confirmed: 1, failed: 0 })

    // Ancienne clé retirée : le jeton a été rechiffré avec la nouvelle.
    clock.advance(HOUR + 1)
    service = createService({ cipher: cipherWith(newKey) })
    expect(await service.maintain()).toMatchObject({ confirmed: 1, failed: 0, revoked: 0 })
  })

  it('désactive un compte retiré de l’org : sessions et jetons d’agent refusés', async () => {
    const who = account({ login: 'allobrice', id: 7 })
    const { session } = await login(who)
    expect(await bearer()).not.toBeNull()
    who.member = false
    clock.advance(HOUR + 1)
    const { logger, logs } = captureLogger()
    service = createService({ logger })
    expect(await service.maintain()).toMatchObject({ revoked: 1 })
    expect(logs.find((log) => log.event === 'auth.user_disabled')?.fields).toMatchObject({
      reason: 'membership',
      detail: 'org_http_404',
    })
    expect(await service.authenticate(session.id)).toBeNull()
    expect(await bearer()).toBeNull()
    expect(await database.client.query('SELECT 1 FROM ui_sessions')).toMatchObject({ rows: [] })
  })

  it('désactive un compte dont l’autorisation GitHub est révoquée, réactivé à la reconnexion', async () => {
    const who = account({ login: 'allobrice', id: 7 })
    await login(who)
    github.revokeAuthorization(who)
    clock.advance(HOUR + 1)
    expect(await service.maintain()).toMatchObject({ revoked: 1 })
    expect(await bearer()).toBeNull()
    await login(who)
    expect(await bearer()).not.toBeNull()
  })

  it('ne désactive personne si GitHub est injoignable, mais ferme les sessions après 24 h', async () => {
    const { session } = await login(account({ login: 'allobrice', id: 7 }))
    github.unavailable = true
    clock.advance(HOUR + 1)
    expect(await service.maintain()).toMatchObject({ failed: 1, revoked: 0, staleSessions: 0 })
    // Session gardée active : seule l'absence de vérification depuis 24 h la ferme.
    for (let hours = 1; hours < 25; hours += 4) {
      expect(await service.authenticate(session.id)).not.toBeNull()
      clock.advance(4 * HOUR)
    }
    expect(await service.maintain()).toMatchObject({ staleSessions: 1, expiredSessions: 0 })
    expect(await service.authenticate(session.id)).toBeNull()
    expect(await bearer()).not.toBeNull()
  })

  it('purge les sessions expirées, GitHub comme dev', async () => {
    const dev = createService({ devLogin: true })
    const devSession = await dev.devLoginAs(toUserId('camille'), META)
    await login(account())
    clock.advance(SESSION_IDLE_MS)
    expect(await service.maintain()).toMatchObject({ expiredSessions: 2 })
    expect(await dev.authenticate(devSession.id)).toBeNull()
  })
})

describe('UiAuthService : accès repo GitHub', () => {
  function policy() {
    return new RepoAccessPolicy({
      users: database.users,
      clock,
      logger: captureLogger().logger,
      org: 'AlloVoisins',
    })
  }

  it('enregistre les repos accessibles au login, puis à chaque revérification', async () => {
    const access = policy()
    service = createService({ repoAccess: access })
    const lea = account({ repos: ['AlloVoisins/ILokYou-Site'] })
    await login(lea)
    const first = await access.viewerFor(toUserId('lea-dev'))
    expect(first.repoAccess).toEqual({
      kind: 'restricted',
      repos: new Set(['allovoisins/ilokyou-site']),
      owners: new Set(['allovoisins']),
    })

    lea.repos = ['AlloVoisins/Front']
    clock.advance(HOUR + 1)
    expect(await service.maintain()).toMatchObject({ confirmed: 1 })
    const second = await access.viewerFor(toUserId('lea-dev'))
    expect(second.repoAccess).toMatchObject({ repos: new Set(['allovoisins/front']) })
  })

  it('une panne de la lecture des repos ne bloque pas la connexion : aucun repo de l’org (fail closed)', async () => {
    const access = policy()
    service = createService({ repoAccess: access })
    github.reposUnavailable = true
    const { session } = await login(account({ repos: ['AlloVoisins/ILokYou-Site'] }))
    expect(await service.authenticate(session.id)).not.toBeNull()
    const viewer = await access.viewerFor(toUserId('lea-dev'))
    expect(viewer.repoAccess).toMatchObject({ repos: new Set() })
  })

  it('accès périmé après 24 h sans relecture ; sans org configurée, aucune restriction', async () => {
    const access = policy()
    await database.users.recordRepoAccess(
      toUserId('brice'),
      { owners: [], repos: ['AlloVoisins/Front'] },
      clock.now(),
    )
    expect((await access.viewerFor(toUserId('brice'))).repoAccess).toMatchObject({
      repos: new Set(['allovoisins/front']),
    })
    clock.advance(24 * HOUR)
    expect((await access.viewerFor(toUserId('brice'))).repoAccess).toMatchObject({
      repos: new Set(),
      owners: new Set(['allovoisins']),
    })
    const open = new RepoAccessPolicy({
      users: database.users,
      clock,
      logger: captureLogger().logger,
      org: null,
    })
    expect((await open.viewerFor(toUserId('brice'))).repoAccess).toEqual({ kind: 'unrestricted' })
  })
})
