import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type { Cipher } from '../ports/Cipher.ts'
import type { Clock } from '../ports/Clock.ts'
import { IdentityRejectedError, type IdentityProvider } from '../ports/IdentityProvider.ts'
import type { LogFields, Logger } from '../ports/Logger.ts'
import type { UiSessionStore } from '../ports/UiSessionStore.ts'
import type { UserStore } from '../ports/UserStore.ts'
import { toUserId, type User, type UserId } from '../viewer.ts'
import { safeReturnTo } from '@context-hub/domain/shared/returnTo.ts'
import type { RepoAccessPolicy } from './RepoAccessPolicy.ts'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

/** Inactivité au-delà de laquelle une session de l'UI expire. */
export const SESSION_IDLE_MS = 8 * HOUR_MS
/** Durée maximale d'une session, activité comprise : reconnexion ensuite. */
export const SESSION_ABSOLUTE_MS = 7 * 24 * HOUR_MS
/** Pas d'écriture de `last_seen_at` à chaque requête : au plus une toutes les 5 minutes. */
export const SESSION_TOUCH_MS = 5 * MINUTE_MS
/** Durée de vie d'une connexion en cours (aller-retour chez le fournisseur). */
export const PENDING_LOGIN_MS = 10 * MINUTE_MS
/** Appartenance à l'org revérifiée au plus toutes les heures (maintenance). */
export const MEMBERSHIP_CHECK_MS = HOUR_MS
/** Au-delà, sans vérification réussie, les sessions de l'UI sont fermées. */
export const MEMBERSHIP_STALE_MS = 24 * HOUR_MS

const SECRET_BYTES = 32

function randomSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url')
}

/** sha-256 hexadécimal de l'identifiant de session : seul ce hash est stocké. */
export function hashSessionId(sessionId: string): string {
  return createHash('sha256').update(sessionId, 'utf8').digest('hex')
}

/** Comparaison à temps constant de deux secrets (jeton CSRF, `state`). */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Connexion en cours, gardée dans un cookie le temps de l'aller-retour chez le fournisseur. */
export interface PendingLogin {
  readonly state: string
  readonly codeVerifier: string
  readonly returnTo: string
}

export interface SessionMeta {
  readonly userAgent: string | null
  readonly ip: string | null
}

export interface OpenedSession {
  /** Valeur du cookie : affichée une fois, seul son hash est stocké. */
  readonly id: string
  readonly absoluteExpiresAt: Date
}

export interface AuthenticatedSession {
  readonly user: User
  readonly csrfToken: string
}

export type LoginRefusal =
  | 'unavailable'
  | 'state_mismatch'
  | 'code_rejected'
  | 'not_member'
  | 'account_conflict'
  | 'provider_error'

export class LoginRefusedError extends Error {
  constructor(readonly reason: LoginRefusal) {
    super(`Connexion refusée : ${reason}`)
    this.name = 'LoginRefusedError'
  }
}

export interface UiAuthDependencies {
  readonly users: UserStore
  readonly sessions: UiSessionStore
  readonly clock: Clock
  readonly logger: Logger
  /** null : connexion GitHub non configurée. */
  readonly identity: IdentityProvider | null
  /** Chiffre les refresh tokens ; requis avec `identity`. */
  readonly cipher: Cipher | null
  /**
   * Comptes existants à rattacher au premier login GitHub (login en minuscules → identifiant), ex.
   * `allobrice → brice`. Sans entrée, un nouveau compte est créé avec le login comme identifiant ;
   * jamais de rattachement implicite d'un compte existant par homonymie.
   */
  readonly githubLinks: ReadonlyMap<string, UserId>
  /** Connexion de dev sans fournisseur (loopback uniquement, vérifié à la configuration). */
  readonly devLogin: boolean
  /** Relit les repos accessibles au login et à chaque revérification ; requis avec `identity`. */
  readonly repoAccess: Pick<RepoAccessPolicy, 'refresh'> | null
}

/** Sessions de l'UI : connexion GitHub, session cookie, jeton CSRF, revérification de l'org. */
export class UiAuthService {
  constructor(private readonly deps: UiAuthDependencies) {}

  get githubEnabled(): boolean {
    return this.deps.identity !== null && this.deps.cipher !== null
  }

  get devLoginEnabled(): boolean {
    return this.deps.devLogin
  }

  /** URL d'autorisation chez le fournisseur et connexion en cours à garder côté navigateur. */
  startLogin(
    returnTo: string | undefined,
    redirectUri: string,
  ): { url: string; pending: PendingLogin } {
    const { identity } = this.deps
    if (identity === null || !this.githubEnabled) throw new LoginRefusedError('unavailable')
    const pending: PendingLogin = {
      state: randomSecret(),
      codeVerifier: randomSecret(),
      returnTo: safeReturnTo(returnTo),
    }
    const codeChallenge = createHash('sha256').update(pending.codeVerifier).digest('base64url')
    return {
      url: identity.authorizeUrl({ state: pending.state, codeChallenge, redirectUri }),
      pending,
    }
  }

  /**
   * Retour du fournisseur : `state`, échange du code, identité, appartenance à l'org, compte, session.
   * @throws LoginRefusedError
   */
  async completeLogin(input: {
    readonly code: string
    readonly state: string
    readonly pending: PendingLogin | null
    readonly redirectUri: string
    readonly meta: SessionMeta
  }): Promise<{ session: OpenedSession; returnTo: string }> {
    const { identity, cipher, users, logger } = this.deps
    if (identity === null || cipher === null) throw new LoginRefusedError('unavailable')
    if (input.pending === null || !sameSecret(input.state, input.pending.state)) {
      throw this.refuse('state_mismatch')
    }
    const now = this.deps.clock.now()
    try {
      const tokens = await identity.exchangeCode({
        code: input.code,
        codeVerifier: input.pending.codeVerifier,
        redirectUri: input.redirectUri,
      })
      const external = await identity.identify(tokens.accessToken)
      const membership = await identity.isAllowed(tokens.accessToken, external.login)
      if (!membership.allowed) {
        throw this.refuse('not_member', { login: external.login, detail: membership.detail })
      }
      const existing = await users.findByGitHubId(external.id)
      const linked = this.deps.githubLinks.get(external.login.toLowerCase())
      const userId = existing?.user.id ?? linked ?? toUserId(external.login.toLowerCase())
      if (tokens.refreshToken === null) logger.info('auth.github_no_refresh_token', { userId })
      const refreshTokenEnc =
        tokens.refreshToken === null ? null : cipher.encrypt(tokens.refreshToken)
      const recorded = await users.recordGitHubLogin(
        userId,
        { identity: external, refreshTokenEnc, at: now },
        existing === null && linked !== undefined,
      )
      if (!recorded) throw this.refuse('account_conflict', { userId })
      await this.deps.repoAccess?.refresh(identity, userId, tokens.accessToken)
      const session = await this.openSession(userId, input.meta)
      logger.info('auth.login', { userId, provider: 'github' })
      return { session, returnTo: input.pending.returnTo }
    } catch (error) {
      if (error instanceof LoginRefusedError) throw error
      if (error instanceof IdentityRejectedError) throw this.refuse('code_rejected')
      logger.error('auth.provider_error', {
        error: error instanceof Error ? error.name : 'unknown',
      })
      throw new LoginRefusedError('provider_error')
    }
  }

  /** Connexion de dev : session pour un compte existant et actif, sans fournisseur. */
  async devLoginAs(userId: UserId, meta: SessionMeta): Promise<OpenedSession> {
    if (!this.deps.devLogin) throw new LoginRefusedError('unavailable')
    const account = await this.deps.users.find(userId)
    if (account === null || account.disabled) throw this.refuse('account_conflict', { userId })
    const session = await this.openSession(userId, meta)
    this.deps.logger.info('auth.login', { userId, provider: 'dev' })
    return session
  }

  /** Session valide portée par le cookie, ou null ; prolonge l'inactivité (au plus 1×/5 min). */
  async authenticate(sessionId: string): Promise<AuthenticatedSession | null> {
    const now = this.deps.clock.now()
    const idHash = hashSessionId(sessionId)
    const record = await this.deps.sessions.find(idHash, now)
    if (record === null) return null
    if (now.getTime() - record.lastSeenAt.getTime() >= SESSION_TOUCH_MS) {
      await this.deps.sessions.touch(idHash, now, this.idleExpiry(now, record.absoluteExpiresAt))
    }
    return { user: record.user, csrfToken: record.csrfToken }
  }

  async logout(sessionId: string): Promise<void> {
    await this.deps.sessions.delete(hashSessionId(sessionId))
  }

  /**
   * Maintenance horaire : purge des sessions expirées, revérification de l'appartenance à l'org
   * (un refus désactive le compte, jetons d'agent compris), fermeture des sessions non revérifiées.
   */
  async maintain(): Promise<LogFields> {
    const { users, sessions, identity, cipher, clock } = this.deps
    const now = clock.now()
    const counts = {
      expiredSessions: await sessions.deleteExpired(now),
      confirmed: 0,
      revoked: 0,
      failed: 0,
    }
    if (identity !== null && cipher !== null) {
      const due = await users.listMembershipChecks(new Date(now.getTime() - MEMBERSHIP_CHECK_MS))
      for (const check of due) {
        const outcome = await this.checkMembership(
          identity,
          cipher,
          check.userId,
          check.refreshTokenEnc,
          now,
        )
        counts[outcome] += 1
      }
    }
    const staleSessions = await sessions.deleteForUncheckedUsers(
      new Date(now.getTime() - MEMBERSHIP_STALE_MS),
    )
    return { ...counts, staleSessions }
  }

  private async checkMembership(
    identity: IdentityProvider,
    cipher: Cipher,
    userId: UserId,
    refreshTokenEnc: string,
    now: Date,
  ): Promise<'confirmed' | 'revoked' | 'failed'> {
    let detail = 'refresh_rejected'
    try {
      const tokens = await identity.refresh(cipher.decrypt(refreshTokenEnc))
      const external = await identity.identify(tokens.accessToken)
      const membership = await identity.isAllowed(tokens.accessToken, external.login)
      if (membership.allowed) {
        const next = tokens.refreshToken === null ? null : cipher.encrypt(tokens.refreshToken)
        await this.deps.users.recordMembership(userId, next, now)
        await this.deps.repoAccess?.refresh(identity, userId, tokens.accessToken)
        return 'confirmed'
      }
      detail = membership.detail
    } catch (error) {
      if (!(error instanceof IdentityRejectedError)) {
        this.deps.logger.error('auth.membership_check_failed', {
          userId,
          error: error instanceof Error ? error.name : 'unknown',
        })
        return 'failed'
      }
    }
    await this.deps.users.disable(userId, now)
    await this.deps.sessions.deleteForUser(userId)
    this.deps.logger.info('auth.user_disabled', { userId, reason: 'membership', detail })
    return 'revoked'
  }

  private async openSession(userId: UserId, meta: SessionMeta): Promise<OpenedSession> {
    const now = this.deps.clock.now()
    const id = randomSecret()
    const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS)
    await this.deps.sessions.create({
      idHash: hashSessionId(id),
      userId,
      csrfToken: randomSecret(),
      at: now,
      idleExpiresAt: this.idleExpiry(now, absoluteExpiresAt),
      absoluteExpiresAt,
      userAgent: meta.userAgent,
      ip: meta.ip,
    })
    return { id, absoluteExpiresAt }
  }

  private idleExpiry(now: Date, absoluteExpiresAt: Date): Date {
    return new Date(Math.min(now.getTime() + SESSION_IDLE_MS, absoluteExpiresAt.getTime()))
  }

  private refuse(reason: LoginRefusal, fields: LogFields = {}): LoginRefusedError {
    this.deps.logger.info('auth.login_refused', { reason, ...fields })
    return new LoginRefusedError(reason)
  }
}
