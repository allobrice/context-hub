import { type OpenAPIHono } from '@hono/zod-openapi'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'

import { LiveChangedSchema } from '@context-hub/domain/live/events.ts'

import type { LiveChanges, LiveSignal } from '../../../application/ports/LiveChanges.ts'
import type { AppEnv } from '../env.ts'
import { ERROR_RESPONSES } from '../schemas.ts'

export const EVENTS_PATH = '/api/events'

/** Silence maximal sur le flux : un commentaire `: ping` garde la connexion ouverte (proxys). */
export const DEFAULT_HEARTBEAT_MS = 25_000

/**
 * Hono impose une réponse JSON typée à `app.openapi` : la route est documentée à part, puis
 * déclarée par `app.get`.
 */
function documentEventsRoute(app: OpenAPIHono<AppEnv>): void {
  app.openAPIRegistry.registerPath({
    method: 'get',
    path: EVENTS_PATH,
    tags: ['Espace'],
    summary: 'Flux SSE des changements (rafraîchissement de l’UI)',
    description:
      'Flux `text/event-stream`. Ne transporte jamais de contenu ni d’identifiant, seulement des noms de domaine. Événements : `ready` (données `{}`, à l’ouverture) ; `changed` (données `{ "domains": [...] }`, domaines à rafraîchir) ; `resync` (données `{}`, des changements ont pu être manqués : tout rafraîchir). Un commentaire `: ping` est envoyé régulièrement.',
    responses: {
      200: {
        description: 'Flux ouvert',
        content: { 'text/event-stream': { schema: z.string() } },
      },
      401: ERROR_RESPONSES[401],
      500: ERROR_RESPONSES[500],
    },
  })
}

/** En-têtes du flux, en plus de ceux de `streamSSE`. */
const SSE_HEADERS = [
  ['Cache-Control', 'no-cache, no-transform'],
  ['X-Accel-Buffering', 'no'],
] as const

export function registerEventsRoutes(
  app: OpenAPIHono<AppEnv>,
  live: LiveChanges,
  heartbeatMs: number,
  shutdown?: AbortSignal,
): void {
  documentEventsRoute(app)

  app.get(EVENTS_PATH, (c) => {
    const response = streamSSE(c, async (stream) => {
      const queue: LiveSignal[] = []
      let wake: (() => void) | undefined
      const state = { closed: false }
      const isClosed = (): boolean => state.closed

      const unsubscribe = live.subscribe((signal) => {
        queue.push(signal)
        wake?.()
      })
      const close = (): void => {
        state.closed = true
        unsubscribe()
        wake?.()
      }
      stream.onAbort(close)
      // Arrêt du serveur : le flux se termine proprement (les autres requêtes sont menées à terme).
      shutdown?.addEventListener('abort', close, { once: true })
      if (shutdown?.aborted === true) close()

      try {
        await stream.writeSSE({ event: 'ready', data: '{}' })
        while (!isClosed()) {
          const signal = queue.shift()
          if (signal === undefined) {
            // Attente d'un signal ; au bout de `heartbeatMs` de silence, un ping.
            const timedOut = await new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => {
                wake = undefined
                resolve(true)
              }, heartbeatMs)
              wake = () => {
                clearTimeout(timer)
                wake = undefined
                resolve(false)
              }
            })
            if (timedOut && !isClosed()) await stream.write(': ping\n\n')
            continue
          }
          if (signal.kind === 'changed') {
            const data = LiveChangedSchema.parse({ domains: signal.domains })
            await stream.writeSSE({ event: 'changed', data: JSON.stringify(data) })
          } else {
            await stream.writeSSE({ event: 'resync', data: '{}' })
          }
        }
      } finally {
        shutdown?.removeEventListener('abort', close)
        unsubscribe()
      }
    })
    // `streamSSE` impose `Cache-Control: no-cache` : on y ajoute `no-transform` (proxys). Posé aussi
    // sur le contexte : Hono y recopie ses en-têtes sur la réponse finale (session cookie de l'UI).
    for (const [name, value] of SSE_HEADERS) {
      response.headers.set(name, value)
      c.header(name, value)
    }
    return response
  })
}
