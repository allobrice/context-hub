/** Adaptateur Teams contre un serveur HTTP local : aucun appel réseau réel. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { NotificationDeliveryError } from '../../application/ports/QuestionNotifier.ts'
import { TeamsWorkflowNotifier } from './TeamsWorkflowNotifier.ts'

const WEBHOOK =
  'https://prod-1.westeurope.logic.azure.com/workflows/abc/triggers/manual/paths/invoke'

interface Received {
  readonly path: string
  readonly contentType: string | undefined
  readonly body: string
}

let server: Server
let base = ''
let received: Received[] = []
const hits = new Map<string, number>()

function respond(request: IncomingMessage, response: ServerResponse, body: string): void {
  const path = request.url ?? '/'
  received.push({ path, contentType: request.headers['content-type'], body })
  const count = (hits.get(path) ?? 0) + 1
  hits.set(path, count)
  if (path.startsWith('/ok')) return void response.writeHead(202).end()
  if (path.startsWith('/flaky')) {
    if (count === 1) return void response.writeHead(429, { 'Retry-After': '2' }).end()
    return void response.writeHead(200).end()
  }
  if (path.startsWith('/down')) return void response.writeHead(503).end('indisponible')
  if (path.startsWith('/bad')) return void response.writeHead(400).end()
  if (path.startsWith('/redirect')) {
    return void response.writeHead(302, { Location: `${base}/ok` }).end()
  }
  // `/slow` : jamais de réponse (timeout).
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      respond(request, response, Buffer.concat(chunks).toString('utf8'))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('adresse inattendue')
  base = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

beforeEach(() => {
  received = []
  hits.clear()
})

/** Envoie au serveur local ce qui partirait vers `WEBHOOK` + `path`. */
function notifierFor(path: string, delays: number[] = []) {
  const localFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    expect(url.startsWith(WEBHOOK)).toBe(true)
    return fetch(`${base}${path}`, init)
  }
  return new TeamsWorkflowNotifier({
    fetch: localFetch,
    timeoutMs: 200,
    sleep: (ms) => {
      delays.push(ms)
      return Promise.resolve()
    },
  })
}

async function failure(promise: Promise<void>): Promise<NotificationDeliveryError> {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  if (!(error instanceof NotificationDeliveryError)) throw new Error('échec attendu')
  return error
}

describe('TeamsWorkflowNotifier', () => {
  it('poste le JSON une fois', async () => {
    await notifierFor('/ok').notify(WEBHOOK, { type: 'message' })
    expect(received).toEqual([
      { path: '/ok', contentType: 'application/json', body: '{"type":"message"}' },
    ])
  })

  it('relance une fois sur 429 après Retry-After', async () => {
    const delays: number[] = []
    await notifierFor('/flaky', delays).notify(WEBHOOK, {})
    expect(received).toHaveLength(2)
    expect(delays).toEqual([2000])
  })

  it('échoue après deux 5xx, sans plus de relance', async () => {
    const error = await failure(notifierFor('/down').notify(WEBHOOK, {}))
    expect(error).toMatchObject({ reason: 'rejected', status: 503 })
    expect(received).toHaveLength(2)
  })

  it('ne relance pas un 4xx', async () => {
    const error = await failure(notifierFor('/bad').notify(WEBHOOK, {}))
    expect(error).toMatchObject({ reason: 'rejected', status: 400 })
    expect(received).toHaveLength(1)
  })

  it('refuse une redirection', async () => {
    const error = await failure(notifierFor('/redirect').notify(WEBHOOK, {}))
    expect(error.reason).toBe('network')
    expect(received.map((request) => request.path)).toEqual(['/redirect'])
  })

  it('abandonne au timeout', async () => {
    const error = await failure(notifierFor('/slow').notify(WEBHOOK, {}))
    expect(error.reason).toBe('timeout')
  })

  it.each([
    'https://example.com/hook',
    'http://prod-1.logic.azure.com/hook',
    'https://prod-1.logic.azure.com:8443/hook',
    'https://user:pw@prod-1.logic.azure.com/hook',
  ])('refuse une URL hors allowlist avant tout envoi, sans la citer : %s', async (url) => {
    const error = await failure(notifierFor('/ok').notify(url, {}))
    expect(error.reason).toBe('invalid-url')
    expect(error.message).not.toContain('example.com')
    expect(error.message).not.toContain('logic.azure.com')
    expect(received).toHaveLength(0)
  })

  it('borne Retry-After (secondes ou date HTTP)', () => {
    const notifier = new TeamsWorkflowNotifier({ now: () => Date.parse('2026-12-18T10:00:00Z') })
    expect(notifier.retryDelay(null)).toBe(1000)
    expect(notifier.retryDelay('3')).toBe(3000)
    expect(notifier.retryDelay('3600')).toBe(5000)
    expect(notifier.retryDelay('Fri, 18 Dec 2026 10:00:02 GMT')).toBe(2000)
    expect(notifier.retryDelay('n’importe quoi')).toBe(1000)
  })
})
