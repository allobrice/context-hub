import {
  apiTokenExpiry,
  apiTokenStatus,
  type ApiToken,
  type ApiTokenLifetime,
  type ApiTokenStatus,
} from '@context-hub/domain/tokens/apiTokens.ts'
import { ApiTokenNotFoundError } from '@context-hub/domain/shared/errors.ts'

import type { ApiTokenStore } from '../ports/ApiTokenStore.ts'
import type { Clock } from '../ports/Clock.ts'
import type { Logger } from '../ports/Logger.ts'
import type { Viewer } from '../viewer.ts'
import { generateApiToken, hashApiToken } from './apiToken.ts'

export type ApiTokenView = ApiToken & { readonly status: ApiTokenStatus }

export interface IssuedApiToken {
  /** Le jeton lui-même : renvoyé une seule fois, jamais stocké ni journalisé. */
  readonly token: string
  readonly apiToken: ApiTokenView
}

export interface ApiTokenServiceDependencies {
  readonly store: ApiTokenStore
  readonly clock: Clock
  readonly logger: Logger
  /** Générateur du jeton (tests) ; défaut : 256 bits aléatoires. */
  readonly generate?: () => string
}

/**
 * Jetons d'agent en libre-service : chacun émet, liste et révoque les siens, jamais ceux d'un
 * autre. Réservé à l'UI connectée (routes `/api/tokens`, canal `ui`).
 */
export class ApiTokenService {
  private readonly generate: () => string

  constructor(private readonly deps: ApiTokenServiceDependencies) {
    this.generate = deps.generate ?? generateApiToken
  }

  async list(viewer: Viewer): Promise<readonly ApiTokenView[]> {
    const now = this.deps.clock.now()
    const tokens = await this.deps.store.listForUser(viewer.userId)
    return tokens.map((token) => this.view(token, now))
  }

  async issue(
    viewer: Viewer,
    input: { readonly label: string; readonly lifetimeDays: ApiTokenLifetime },
  ): Promise<IssuedApiToken> {
    const now = this.deps.clock.now()
    const token = this.generate()
    const issued = await this.deps.store.issue({
      userId: viewer.userId,
      tokenHash: hashApiToken(token),
      label: input.label,
      at: now,
      expiresAt: apiTokenExpiry(now, input.lifetimeDays),
    })
    this.deps.logger.info('token.issued', { userId: viewer.userId, tokenId: issued.id })
    return { token, apiToken: this.view(issued, now) }
  }

  async revoke(viewer: Viewer, id: string): Promise<ApiTokenView> {
    const now = this.deps.clock.now()
    const revoked = await this.deps.store.revoke(viewer.userId, id, now)
    if (revoked === null) throw new ApiTokenNotFoundError(id)
    this.deps.logger.info('token.revoked', { userId: viewer.userId, tokenId: id })
    return this.view(revoked, now)
  }

  private view(token: ApiToken, now: Date): ApiTokenView {
    return { ...token, status: apiTokenStatus(token, now) }
  }
}
