import {
  apiTokenExpiry,
  apiTokenStatus,
  type ApiToken,
} from '@context-hub/domain/tokens/apiTokens.ts'
import { ContextNotFoundError } from '@context-hub/domain/shared/errors.ts'

import type { Clock } from '../../application/ports/Clock.ts'
import type {
  AgentToken,
  IssuedAgentToken,
  NewAgentToken,
  TokenRepository,
} from '../../application/ports/TokenRepository.ts'
import { simulateMutation, simulatePrimary, type SimulationOptions } from './simulation.ts'

/** Jetons de démo : un jeton actif, un révoqué. */
function demoTokens(): ApiToken[] {
  return [
    {
      id: 'tok-demo-portable',
      label: 'Portable',
      createdAt: '2026-11-02T09:00:00.000Z',
      lastUsedAt: '2026-11-23T10:30:00.000Z',
      expiresAt: '2027-01-31T09:00:00.000Z',
      revokedAt: null,
    },
    {
      id: 'tok-demo-ancien',
      label: 'Ancien poste',
      createdAt: '2026-08-14T08:00:00.000Z',
      lastUsedAt: '2026-09-01T17:12:00.000Z',
      expiresAt: null,
      revokedAt: '2026-10-05T12:00:00.000Z',
    },
  ]
}

export class InMemoryTokenRepository implements TokenRepository {
  private tokens: ApiToken[] = demoTokens()
  private sequence = 0

  constructor(
    private readonly simulation: SimulationOptions,
    private readonly clock: Clock,
  ) {}

  list(): Promise<readonly AgentToken[]> {
    return simulatePrimary(this.simulation, () => {
      const now = this.clock.now()
      return [...this.tokens]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((token) => ({ ...token, status: apiTokenStatus(token, now) }))
    })
  }

  issue(input: NewAgentToken): Promise<IssuedAgentToken> {
    return simulateMutation(this.simulation, () => {
      const now = this.clock.now()
      this.sequence += 1
      const expiresAt = apiTokenExpiry(now, input.lifetimeDays)
      const token: ApiToken = {
        id: `tok-${String(this.sequence)}`,
        label: input.label.trim(),
        createdAt: now.toISOString(),
        lastUsedAt: null,
        expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
        revokedAt: null,
      }
      this.tokens = [token, ...this.tokens]
      return {
        token: `chub_demo-${String(this.sequence)}-non-utilisable-hors-de-la-demo`,
        apiToken: { ...token, status: apiTokenStatus(token, now) },
      }
    })
  }

  revoke(id: string): Promise<AgentToken> {
    return simulateMutation(this.simulation, () => {
      const now = this.clock.now()
      const found = this.tokens.find((token) => token.id === id)
      if (found === undefined) throw new ContextNotFoundError(id, '—')
      const revoked = found.revokedAt === null ? { ...found, revokedAt: now.toISOString() } : found
      this.tokens = this.tokens.map((token) => (token.id === id ? revoked : token))
      return { ...revoked, status: apiTokenStatus(revoked, now) }
    })
  }
}
