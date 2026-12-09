import { describe, expect, it } from 'vitest'

import { apiTokenExpiry, apiTokenStatus, type ApiToken } from './apiTokens.ts'

const NOW = new Date('2026-12-09T12:00:00.000Z')
const token = (overrides: Partial<ApiToken> = {}): ApiToken => ({
  id: 't1',
  label: 'Portable',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  ...overrides,
})

describe('apiTokenStatus', () => {
  it('actif sans expiration', () => {
    expect(apiTokenStatus(token(), NOW)).toBe('active')
  })

  it('expiré à l’échéance exacte', () => {
    expect(apiTokenStatus(token({ expiresAt: NOW.toISOString() }), NOW)).toBe('expired')
    expect(apiTokenStatus(token({ expiresAt: '2026-12-10T00:00:00.000Z' }), NOW)).toBe('active')
  })

  it('la révocation l’emporte sur l’expiration', () => {
    const revoked = token({ expiresAt: '2026-12-01T00:00:00.000Z', revokedAt: NOW.toISOString() })
    expect(apiTokenStatus(revoked, NOW)).toBe('revoked')
  })
})

describe('apiTokenExpiry', () => {
  it('ajoute la durée en jours, ou null sans expiration', () => {
    expect(apiTokenExpiry(NOW, 90)?.toISOString()).toBe('2027-03-09T12:00:00.000Z')
    expect(apiTokenExpiry(NOW, null)).toBeNull()
  })
})
