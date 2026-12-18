/**
 * Webhook Teams d'un workspace par l'API : réservé à l'UI (humain), jamais renvoyé ni journalisé.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ApiErrorSchema } from '@mnemo/domain/schemas/errors.ts'
import {
  NotificationTestResultSchema,
  WorkspaceDetailSchema,
} from '@mnemo/domain/schemas/workspaces.ts'

import { RecordingNotifier, TEST_WEBHOOK } from '../../../test/recordingNotifier.ts'
import { createTestApp, type TestApp } from '../../../test/testApp.ts'

const BASE = '/api/workspaces/migration-auth'
/** Fragments du secret : ni l'hôte ni la signature ne doivent sortir. */
const SECRET_PARTS = ['logic.azure.com', 'TeStSiGnAtUrE']

let api: TestApp
let notifier: RecordingNotifier
/** Corps de toutes les réponses reçues pendant le test. */
let bodies: string[]

beforeEach(async () => {
  notifier = new RecordingNotifier()
  api = await createTestApp({ questionNotifier: notifier })
  bodies = []
})

afterEach(() => api.close())

async function call(path: string, options: Parameters<TestApp['request']>[1] = {}) {
  const response = await api.request(path, options)
  const text = await response.text()
  bodies.push(text)
  return { status: response.status, json: (): unknown => JSON.parse(text) }
}

function expectNoLeak(): void {
  const everything = [...bodies, JSON.stringify(api.logs)].join('\n')
  for (const part of SECRET_PARTS) expect(everything).not.toContain(part)
}

describe('webhook Teams par l’API', () => {
  it('PATCH : configuré, puis retiré ; jamais renvoyé', async () => {
    const set = await call(BASE, { method: 'PATCH', body: { notifyWebhook: TEST_WEBHOOK } })
    expect(set.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(set.json()).notifyWebhookConfigured).toBe(true)
    const read = await call(BASE)
    expect(WorkspaceDetailSchema.parse(read.json()).notifyWebhookConfigured).toBe(true)
    const removed = await call(BASE, { method: 'PATCH', body: { notifyWebhook: null } })
    expect(WorkspaceDetailSchema.parse(removed.json()).notifyWebhookConfigured).toBe(false)
    expectNoLeak()
  })

  it('PATCH : 422 notify-webhook-invalid hors allowlist', async () => {
    const response = await call(BASE, {
      method: 'PATCH',
      body: { notifyWebhook: 'https://logic.azure.com.evil.io/hook' },
    })
    expect(response.status).toBe(422)
    expect(ApiErrorSchema.parse(response.json())).toMatchObject({
      code: 'WORKSPACE_RULE',
      details: { violation: 'notify-webhook-invalid' },
    })
  })

  it('aucune réponse workspace ne contient le webhook, une question notifie', async () => {
    await call('/api/workspaces', {
      method: 'POST',
      body: { title: 'Paiement 3x', slug: 'paiement-3x', notifyWebhook: TEST_WEBHOOK },
    })
    await call(BASE, { method: 'PATCH', body: { notifyWebhook: TEST_WEBHOOK } })
    const posted = await call(`${BASE}/entries`, {
      method: 'POST',
      body: { kind: 'question', body: 'On garde les cookies ?' },
    })
    expect(posted.status).toBe(201)
    await api.workspaces.settleNotifications()
    expect(notifier.sent).toHaveLength(1)
    await call('/api/workspaces?status=all')
    await call(BASE)
    await call('/api/workspaces/paiement-3x')
    await call(`${BASE}/entries?since=1&limit=100`)
    await call('/api/questions')
    await call('/api/workspace')
    expectNoLeak()
  })

  it('notify-test : envoyé, échec, ou 422 sans webhook', async () => {
    const missing = await call(`${BASE}/notify-test`, { method: 'POST' })
    expect(missing.status).toBe(422)
    await call(BASE, { method: 'PATCH', body: { notifyWebhook: TEST_WEBHOOK } })
    const sent = await call(`${BASE}/notify-test`, { method: 'POST' })
    expect(NotificationTestResultSchema.parse(sent.json())).toEqual({ delivered: true })
    notifier.fail = true
    const failed = await call(`${BASE}/notify-test`, { method: 'POST' })
    expect(NotificationTestResultSchema.parse(failed.json())).toEqual({ delivered: false })
    expectNoLeak()
  })

  it('jeton d’agent : 403 sur PATCH, notify-test et la création avec webhook', async () => {
    const patch = await call(BASE, {
      method: 'PATCH',
      channel: 'agent',
      body: { notifyWebhook: TEST_WEBHOOK },
    })
    expect(patch.status).toBe(403)
    const test = await call(`${BASE}/notify-test`, { method: 'POST', channel: 'agent' })
    expect(test.status).toBe(403)
    const created = await call('/api/workspaces', {
      method: 'POST',
      channel: 'agent',
      body: { title: 'Session', slug: 'par-session', notifyWebhook: TEST_WEBHOOK },
    })
    expect(created.status).toBe(403)
    expect(ApiErrorSchema.parse(created.json()).code).toBe('HUMAN_CHANNEL_REQUIRED')
    const plain = await call('/api/workspaces', {
      method: 'POST',
      channel: 'agent',
      body: { title: 'Session', slug: 'par-session' },
    })
    expect(plain.status).toBe(201)
    expect(WorkspaceDetailSchema.parse(plain.json()).notifyWebhookConfigured).toBe(false)
  })
})
