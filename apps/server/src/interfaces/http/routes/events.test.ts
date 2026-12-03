/**
 * Flux SSE `/api/events` : ouverture, diffusion des changements (domaines seulement), ping,
 * désabonnement à la fermeture du flux et documentation OpenAPI.
 */
import { afterEach, describe, expect, it } from 'vitest'

import { LiveChangedSchema } from '@context-hub/domain/live/events.ts'

import type { LiveChanges, LiveSignal } from '../../../application/ports/LiveChanges.ts'
import { PROMPT } from '../../../test/missionFixtures.ts'
import { createTestApp, type TestApp } from '../../../test/testApp.ts'

let api: TestApp | undefined

afterEach(async () => {
  await api?.close()
  api = undefined
})

/** Lit le flux jusqu'à ce que `done` soit vrai sur le texte reçu (échec au bout de 5 s). */
async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: (text: string) => boolean,
): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + 5000
  while (!done(text)) {
    if (Date.now() > deadline) throw new Error(`Flux incomplet : ${JSON.stringify(text)}`)
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`Flux terminé : ${JSON.stringify(text)}`)
    text += decoder.decode(chunk.value, { stream: true })
  }
  return text
}

async function openStream(app: TestApp) {
  const response = await app.request('/api/events')
  expect(response.status).toBe(200)
  const body = response.body
  if (body === null) throw new Error('Corps absent')
  return { response, reader: body.getReader() }
}

describe('GET /api/events', () => {
  it('401 sans jeton', async () => {
    api = await createTestApp()
    const response = await api.request('/api/events', { token: null })
    expect(response.status).toBe(401)
  })

  it('200 text/event-stream, en-têtes de non-mise en cache, premier message ready', async () => {
    api = await createTestApp()
    const { response, reader } = await openStream(api)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    const text = await readUntil(reader, (t) => t.includes('\n\n'))
    expect(text).toBe('event: ready\ndata: {}\n\n')
    await reader.cancel()
  })

  it('changed après une écriture par l’API : noms de domaine seulement, ni slug ni identifiant', async () => {
    api = await createTestApp({ demoMissions: false })
    const { reader } = await openStream(api)
    await readUntil(reader, (t) => t.includes('event: ready'))
    const created = await api.request('/api/missions', {
      method: 'POST',
      body: {
        title: 'Réduire le LCP de la home',
        summary: 'Précharger l’image héro.',
        prompt: PROMPT,
        priority: 'P2',
        tags: ['perf'],
        scope: { kind: 'team', team: 'allovoisins' },
        origin: { label: 'Audit', batchId: null },
        codeRef: { repo: 'allovoisins/front', commit: 'abc1234', files: ['app/pages/index.vue'] },
        linkedContextIds: [],
      },
    })
    expect(created.status).toBe(201)
    const text = await readUntil(reader, (t) => t.includes('event: changed'))
    const message = text.slice(text.indexOf('event: changed'))
    const data = /data: (.*)\n/.exec(message)?.[1] ?? ''
    expect(LiveChangedSchema.parse(JSON.parse(data)).domains).toContain('missions')
    expect(message).not.toMatch(/reduire|lcp|mission-|ctx-|brice/i)
    await reader.cancel()
  })

  it('envoie un commentaire ping après heartbeatMs de silence', async () => {
    api = await createTestApp({ heartbeatMs: 20 })
    const { reader } = await openStream(api)
    const text = await readUntil(reader, (t) => t.includes(': ping'))
    expect(text).toContain(': ping\n\n')
    await reader.cancel()
  })

  it('relaie resync', async () => {
    let emit: ((signal: LiveSignal) => void) | undefined
    const live: LiveChanges = {
      subscribe: (listener) => {
        emit = listener
        return () => undefined
      },
      close: () => Promise.resolve(),
    }
    api = await createTestApp({ live })
    const { reader } = await openStream(api)
    await readUntil(reader, (t) => t.includes('event: ready'))
    emit?.({ kind: 'resync' })
    const text = await readUntil(reader, (t) => t.includes('event: resync'))
    expect(text).toContain('event: resync\ndata: {}\n\n')
    await reader.cancel()
  })

  it('se désabonne du relais à la fermeture du flux', async () => {
    let active = 0
    const live: LiveChanges = {
      subscribe: () => {
        active += 1
        let released = false
        return () => {
          if (released) return
          released = true
          active -= 1
        }
      },
      close: () => Promise.resolve(),
    }
    api = await createTestApp({ live })
    const { reader } = await openStream(api)
    await readUntil(reader, (t) => t.includes('event: ready'))
    expect(active).toBe(1)
    await reader.cancel()
    await expect.poll(() => active).toBe(0)
  })

  it('le signal d’arrêt termine le flux ouvert, le reste de l’app continue de répondre', async () => {
    const controller = new AbortController()
    api = await createTestApp({ shutdownSignal: controller.signal })
    const { reader } = await openStream(api)
    await readUntil(reader, (t) => t.includes('event: ready'))
    controller.abort()
    await expect.poll(async () => (await reader.read()).done).toBe(true)
    expect((await api.request('/api/workspace')).status).toBe(200)
  })

  it('est documenté dans le contrat OpenAPI (text/event-stream)', async () => {
    api = await createTestApp()
    const response = await api.request('/api/openapi.json')
    const document: unknown = await response.json()
    expect(document).toMatchObject({
      paths: {
        '/api/events': {
          get: { responses: { 200: { content: { 'text/event-stream': {} } } } },
        },
      },
    })
  })
})
