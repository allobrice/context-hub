import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AuthService } from '../../../application/auth/AuthService.ts'
import { hashApiToken } from '../../../application/auth/apiToken.ts'
import type { UserStore } from '../../../application/ports/UserStore.ts'
import { toUserId } from '../../../application/viewer.ts'
import { TEST_TOKEN } from '../../../test/testDatabase.ts'
import { createTestApp, type TestApp } from '../../../test/testApp.ts'
import type { AppEnv } from '../env.ts'
import { authenticate } from './authenticate.ts'

let api: TestApp

beforeEach(async () => {
  api = await createTestApp()
})

afterEach(() => api.close())

/** Révoque ou fait expirer le jeton de Brice (SQL brut : les interfaces ne voient pas le schéma). */
async function setTestToken(column: 'revoked_at' | 'expires_at'): Promise<void> {
  await api.database.client.query(
    `UPDATE api_tokens SET ${column} = '2020-01-01T00:00:00.000Z' WHERE token_hash = $1`,
    [hashApiToken(TEST_TOKEN)],
  )
}

describe('authenticate', () => {
  it('accepte un jeton valide', async () => {
    expect((await api.request('/api/contexts', { channel: 'agent' })).status).toBe(200)
  })

  it.each([
    ['révoqué', 'revoked_at'],
    ['expiré', 'expires_at'],
  ] as const)('refuse un jeton %s sur l’API (401)', async (_label, column) => {
    await setTestToken(column)
    const response = await api.request('/api/contexts', { channel: 'agent' })
    expect(response.status).toBe(401)
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer')
  })

  it('refuse un jeton révoqué sur /mcp (401)', async () => {
    await setTestToken('revoked_at')
    const response = await api.fetch('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })
    expect(response.status).toBe(401)
  })
})

describe('authenticate : canal', () => {
  it('pose le canal agent pour un jeton Bearer', async () => {
    const store: Pick<UserStore, 'authenticate'> = {
      authenticate: () => Promise.resolve({ id: toUserId('brice'), name: 'Brice' }),
    }
    const app = new Hono<AppEnv>()
    app.use(authenticate(new AuthService(store, { now: () => new Date() })))
    app.get('/', (c) => c.json({ channel: c.var.channel, viewer: c.var.viewer }))
    const response = await app.request('/', { headers: { Authorization: 'Bearer mnemo_x' } })
    expect(await response.json()).toEqual({
      channel: 'agent',
      viewer: { userId: 'brice', repoAccess: { kind: 'unrestricted' } },
    })
  })
})
