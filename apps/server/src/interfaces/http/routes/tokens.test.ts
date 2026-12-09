import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEMO_NOW } from '@context-hub/domain/fixtures/now.ts'
import { ApiErrorSchema } from '@context-hub/domain/schemas/errors.ts'
import {
  ApiTokenListSchema,
  ApiTokenSchema,
  IssuedApiTokenSchema,
} from '@context-hub/domain/schemas/apiTokens.ts'

import { ManualClock } from '../../../test/manualClock.ts'
import { CAMILLE_TOKEN, createTestApp, type TestApp } from '../../../test/testApp.ts'

let api: TestApp
let clock: ManualClock

beforeEach(async () => {
  clock = new ManualClock(DEMO_NOW)
  api = await createTestApp({ clock })
})

afterEach(() => api.close())

async function issue(body: unknown = { label: 'Portable' }, token?: string) {
  const response = await api.request('/api/tokens', {
    method: 'POST',
    body,
    ...(token === undefined ? {} : { token }),
  })
  expect(response.status).toBe(201)
  return IssuedApiTokenSchema.parse(await response.json())
}

async function list(token?: string) {
  const response = await api.request('/api/tokens', token === undefined ? {} : { token })
  expect(response.status).toBe(200)
  return ApiTokenListSchema.parse(await response.json()).tokens
}

/** Requête faite AVEC le jeton émis, comme une session Claude Code. */
function asAgent(token: string, path = '/api/missions') {
  return api.request(path, { token, channel: 'agent' })
}

function mcpPing(token: string) {
  return api.fetch('http://localhost/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
}

describe('jetons d’agent en libre-service', () => {
  it('émet un jeton utilisable tout de suite sur l’API et le MCP, 90 jours par défaut', async () => {
    const { token, apiToken } = await issue()
    expect(token).toMatch(/^chub_[\w-]{43}$/)
    expect(apiToken).toMatchObject({
      label: 'Portable',
      status: 'active',
      revokedAt: null,
      lastUsedAt: null,
      expiresAt: new Date(Date.parse(DEMO_NOW) + 90 * 24 * 3600 * 1000).toISOString(),
    })
    expect((await asAgent(token)).status).toBe(200)
    // Sans `initialize`, le MCP répond 400 : l'authentification, elle, est passée.
    expect((await mcpPing(token)).status).not.toBe(401)
  })

  it('sans expiration sur demande ; durée hors liste refusée (400)', async () => {
    expect((await issue({ label: 'CI', lifetimeDays: null })).apiToken.expiresAt).toBeNull()
    const refused = await api.request('/api/tokens', {
      method: 'POST',
      body: { label: 'CI', lifetimeDays: 45 },
    })
    expect(refused.status).toBe(400)
  })

  it('libellé vide après nettoyage : 400', async () => {
    const response = await api.request('/api/tokens', { method: 'POST', body: { label: '   ' } })
    expect(response.status).toBe(400)
  })

  it('la liste ne montre que mes jetons, jamais le jeton ni son hash', async () => {
    const mine = await issue({ label: 'Portable' })
    await issue({ label: 'Camille' }, CAMILLE_TOKEN)
    const tokens = await list()
    expect(tokens.map((token) => token.id)).toContain(mine.apiToken.id)
    expect(tokens.map((token) => token.label)).not.toContain('Camille')
    const raw = JSON.stringify(tokens)
    expect(raw).not.toContain(mine.token)
    expect(raw).not.toContain('tokenHash')
  })

  it('note la dernière utilisation', async () => {
    const { token, apiToken } = await issue()
    clock.advance(60_000)
    await asAgent(token)
    const used = (await list()).find((entry) => entry.id === apiToken.id)
    expect(used?.lastUsedAt).toBe(clock.now().toISOString())
  })

  it('révocation : refusé dès la requête suivante, sur l’API comme sur le MCP', async () => {
    const { token, apiToken } = await issue()
    const response = await api.request(`/api/tokens/${apiToken.id}/revoke`, { method: 'POST' })
    expect(response.status).toBe(200)
    expect(ApiTokenSchema.parse(await response.json())).toMatchObject({
      id: apiToken.id,
      status: 'revoked',
      revokedAt: clock.now().toISOString(),
    })
    expect((await asAgent(token)).status).toBe(401)
    expect((await mcpPing(token)).status).toBe(401)
  })

  it('révoquer deux fois garde la date de la première révocation', async () => {
    const { apiToken } = await issue()
    await api.request(`/api/tokens/${apiToken.id}/revoke`, { method: 'POST' })
    const first = clock.now().toISOString()
    clock.advance(60_000)
    const again = await api.request(`/api/tokens/${apiToken.id}/revoke`, { method: 'POST' })
    expect(ApiTokenSchema.parse(await again.json()).revokedAt).toBe(first)
  })

  it('le jeton d’un autre ou un jeton inconnu : 404, rien n’est révoqué', async () => {
    const camille = await issue({ label: 'Camille' }, CAMILLE_TOKEN)
    const response = await api.request(`/api/tokens/${camille.apiToken.id}/revoke`, {
      method: 'POST',
    })
    expect(response.status).toBe(404)
    expect(ApiErrorSchema.parse(await response.json()).code).toBe('NOT_FOUND')
    expect((await asAgent(camille.token)).status).toBe(200)
    expect((await api.request('/api/tokens/inconnu/revoke', { method: 'POST' })).status).toBe(404)
  })

  it('expiré : marqué comme tel et refusé', async () => {
    const { token, apiToken } = await issue({ label: 'Court', lifetimeDays: 30 })
    clock.advance(30 * 24 * 3600 * 1000)
    expect((await asAgent(token)).status).toBe(401)
    expect((await list()).find((entry) => entry.id === apiToken.id)?.status).toBe('expired')
  })

  it('un jeton d’agent ne liste ni n’émet de jetons (403)', async () => {
    for (const method of ['GET', 'POST']) {
      const response = await api.request('/api/tokens', {
        method,
        ...(method === 'POST' ? { body: { label: 'x' } } : {}),
        channel: 'agent',
      })
      expect(response.status).toBe(403)
      expect(ApiErrorSchema.parse(await response.json()).code).toBe('HUMAN_CHANNEL_REQUIRED')
    }
  })

  it('le jeton émis n’apparaît dans aucun journal', async () => {
    const { token } = await issue()
    expect(JSON.stringify(api.logs)).not.toContain(token)
    expect(api.logs.some((log) => log.event === 'token.issued')).toBe(true)
  })
})
