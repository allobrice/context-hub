/** Notification Teams des questions : déclenchement, échec sans conséquence, secret jamais exposé. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEMO_NOW } from '@mnemo/domain/fixtures/now.ts'
import {
  WorkspaceClosedError,
  WorkspaceForbiddenError,
  WorkspaceRuleError,
} from '@mnemo/domain/shared/errors.ts'

import { createTestApp, type TestApp } from '../../test/testApp.ts'
import { BRICE, CAMILLE } from '../../test/testDatabase.ts'
import { ManualClock } from '../../test/manualClock.ts'
import { RecordingNotifier, TEST_WEBHOOK } from '../../test/recordingNotifier.ts'
import { cipherWith } from '../../test/testCipher.ts'

const SLUG = 'migration-auth'
/** L'URL telle que la revue du domaine la normalise (port 443 implicite). */
const REVIEWED_WEBHOOK = TEST_WEBHOOK.replace(':443', '')

let api: TestApp
let notifier: RecordingNotifier

beforeEach(async () => {
  notifier = new RecordingNotifier()
  api = await createTestApp({ clock: new ManualClock(DEMO_NOW), questionNotifier: notifier })
})

afterEach(() => api.close())

const service = () => api.workspaces

async function configure(slug = SLUG) {
  return service().updateSettings(BRICE, slug, { notifyWebhook: TEST_WEBHOOK })
}

async function post(kind: 'question' | 'note' | 'decision', body = 'On garde les cookies ?') {
  const entry = await service().postEntry(BRICE, SLUG, {
    session: 'web-1',
    repo: 'allovoisins/front',
    kind,
    body,
    files: [],
  })
  await service().settleNotifications()
  return entry
}

async function lastEntries(count: number) {
  const page = await service().readEntries(BRICE, SLUG, { before: 10_000, limit: count })
  return page.entries
}

describe('réglage du webhook', () => {
  it('enregistre un webhook chiffré : configuré, jamais renvoyé, et le journalise sans l’URL', async () => {
    const detail = await configure()
    expect(detail.notifyWebhookConfigured).toBe(true)
    expect(JSON.stringify(detail)).not.toContain('logic.azure.com')
    const [entry] = await lastEntries(1)
    expect(entry?.body).toBe('Brice a configuré la notification Teams des questions.')
    const { rows } = await api.database.client.query<{ encrypted: string | null }>(
      'SELECT notify_webhook_encrypted AS encrypted FROM workspaces WHERE slug = $1',
      [SLUG],
    )
    expect(rows[0]?.encrypted).toBeTruthy()
    expect(rows[0]?.encrypted).not.toContain('logic.azure.com')
  })

  it('retire le webhook (null)', async () => {
    await configure()
    const detail = await service().updateSettings(BRICE, SLUG, { notifyWebhook: null })
    expect(detail.notifyWebhookConfigured).toBe(false)
    const [entry] = await lastEntries(1)
    expect(entry?.body).toBe('Brice a retiré la notification Teams des questions.')
  })

  it.each([
    'http://prod-1.logic.azure.com/x',
    'https://logic.azure.com.evil.io/x',
    'https://user@prod-1.logic.azure.com/x',
  ])('refuse une URL hors allowlist : %s', async (url) => {
    await expect(service().updateSettings(BRICE, SLUG, { notifyWebhook: url })).rejects.toEqual(
      new WorkspaceRuleError('notify-webhook-invalid'),
    )
  })

  it('refuse un non-membre et un workspace fermé', async () => {
    await expect(
      service().updateSettings(CAMILLE, 'perf-lcp-home', { notifyWebhook: TEST_WEBHOOK }),
    ).rejects.toBeInstanceOf(WorkspaceForbiddenError)
    await expect(
      service().updateSettings(BRICE, 'upgrade-node-24', { notifyWebhook: TEST_WEBHOOK }),
    ).rejects.toBeInstanceOf(WorkspaceClosedError)
  })

  it('à la création', async () => {
    const detail = await service().create(BRICE, {
      title: 'Paiement en 3 fois',
      slug: 'paiement-3x',
      goal: '',
      repos: [],
      linkedContextIds: [],
      notifyWebhook: TEST_WEBHOOK,
    })
    expect(detail.notifyWebhookConfigured).toBe(true)
    await expect(
      service().create(BRICE, {
        title: 'Autre',
        slug: 'autre',
        goal: '',
        repos: [],
        linkedContextIds: [],
        notifyWebhook: 'https://example.com/hook',
      }),
    ).rejects.toEqual(new WorkspaceRuleError('notify-webhook-invalid'))
  })
})

describe('notification d’une question', () => {
  it('une question notifie une fois, avec la card vers la question', async () => {
    await configure()
    const entry = await post('question')
    expect(notifier.sent).toHaveLength(1)
    const [sent] = notifier.sent
    expect(sent?.url).toBe(REVIEWED_WEBHOOK)
    const json = JSON.stringify(sent?.payload)
    expect(json).toContain(`Question #${entry.seq}`)
    expect(json).toContain('On garde les cookies ?')
    expect(json).toContain(`http://localhost:5173/workspaces/${SLUG}#question-${entry.seq}`)
  })

  it('une note, une décision ou un workspace sans webhook ne notifient pas', async () => {
    await post('question')
    expect(notifier.sent).toHaveLength(0)
    await configure()
    await post('note')
    await post('decision')
    expect(notifier.sent).toHaveLength(0)
  })

  it('un envoi en échec laisse la question publiée et ajoute une entrée system', async () => {
    await configure()
    notifier.fail = true
    const entry = await post('question')
    expect(entry.kind).toBe('question')
    const [question, system] = await lastEntries(2)
    expect(question?.seq).toBe(entry.seq)
    expect(system).toMatchObject({
      kind: 'system',
      author: { system: 'notification' },
      body: `Notification Teams non envoyée pour la question #${entry.seq}.`,
    })
    const failure = api.logs.find((log) => log.event === 'workspace.notification_failed')
    expect(failure?.fields).toMatchObject({ slug: SLUG, seq: entry.seq, reason: 'rejected' })
    expect(JSON.stringify(api.logs)).not.toContain('logic.azure.com')
  })
})

describe('envoyer un test', () => {
  it('envoie le message de test, ou signale l’absence de webhook', async () => {
    await expect(service().sendTestNotification(BRICE, SLUG)).rejects.toEqual(
      new WorkspaceRuleError('notify-webhook-missing'),
    )
    await configure()
    expect(await service().sendTestNotification(BRICE, SLUG)).toEqual({ delivered: true })
    expect(JSON.stringify(notifier.sent[0]?.payload)).toContain('Test de notification')
    notifier.fail = true
    expect(await service().sendTestNotification(BRICE, SLUG)).toEqual({ delivered: false })
  })
})

describe('rotation de MNEMO_ENCRYPTION_KEY', () => {
  const OLD_KEY = Buffer.alloc(32, 1)
  const NEW_KEY = Buffer.alloc(32, 2)

  async function storedWebhook(slug: string): Promise<string | null> {
    const { rows } = await api.database.client.query<{ encrypted: string | null }>(
      'SELECT notify_webhook_encrypted AS encrypted FROM workspaces WHERE slug = $1',
      [slug],
    )
    return rows[0]?.encrypted ?? null
  }

  async function storeWebhook(slug: string, encrypted: string): Promise<void> {
    await api.database.client.query(
      'UPDATE workspaces SET notify_webhook_encrypted = $1 WHERE slug = $2',
      [encrypted, slug],
    )
  }

  async function rotate() {
    const task = api.maintenance.find(({ name }) => name === 'notify-webhooks')
    return task?.run()
  }

  it('rechiffre avec la clé courante un webhook chiffré avec l’ancienne, puis ne touche plus à rien', async () => {
    await api.close()
    notifier = new RecordingNotifier()
    const cipher = cipherWith(NEW_KEY, [OLD_KEY])
    api = await createTestApp({
      clock: new ManualClock(DEMO_NOW),
      questionNotifier: notifier,
      cipher,
    })
    await storeWebhook(SLUG, cipherWith(OLD_KEY).encrypt(TEST_WEBHOOK))
    // Illisible par toutes les clés : compté, jamais effacé.
    await storeWebhook('avis-clients', cipherWith(Buffer.alloc(32, 3)).encrypt(TEST_WEBHOOK))

    expect(await rotate()).toEqual({ rotated: 1, unreadable: 1 })
    const rotated = await storedWebhook(SLUG)
    expect(rotated !== null && cipherWith(NEW_KEY).decrypt(rotated)).toBe(TEST_WEBHOOK)
    expect(await storedWebhook('avis-clients')).not.toBeNull()
    expect(await rotate()).toEqual({ rotated: 0, unreadable: 1 })
    expect(await storedWebhook(SLUG)).toBe(rotated)

    // Sans l'ancienne clé, l'envoi marche encore.
    await post('question')
    expect(notifier.sent.map(({ url }) => url)).toEqual([REVIEWED_WEBHOOK])
  })
})

describe('arrêt du serveur', () => {
  it('attend les envois en cours au plus le délai donné, puis n’en lance plus aucun', async () => {
    await configure()
    notifier.hang = true
    await service().postEntry(BRICE, SLUG, {
      session: 'web-1',
      repo: 'allovoisins/front',
      kind: 'question',
      body: 'Teams ne répond plus ?',
      files: [],
    })
    const started = Date.now()
    await service().stopNotifications(50)
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(notifier.sent).toHaveLength(1)

    notifier.hang = false
    await service().postEntry(BRICE, SLUG, {
      session: 'web-1',
      repo: 'allovoisins/front',
      kind: 'question',
      body: 'Et pendant l’arrêt ?',
      files: [],
    })
    expect(notifier.sent).toHaveLength(1)
  })
})
