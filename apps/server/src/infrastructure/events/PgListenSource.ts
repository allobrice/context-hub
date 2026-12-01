import pg from 'pg'

import type { ListenSource } from '../../application/ports/LiveChanges.ts'
import type { Logger } from '../../application/ports/Logger.ts'
import { LIVE_CHANNEL } from './liveTables.ts'

export interface PgListenRetry {
  /** Attente avant la première nouvelle tentative, doublée à chaque échec. */
  readonly initialMs: number
  /** Plafond de l'attente entre deux tentatives. */
  readonly maxMs: number
}

const DEFAULT_RETRY: PgListenRetry = { initialMs: 500, maxMs: 30_000 }

/** Ferme un client dont on ne veut plus rien entendre (erreurs de fermeture comprises). */
async function discard(client: pg.Client): Promise<void> {
  client.removeAllListeners()
  client.on('error', () => undefined)
  await client.end().catch(() => undefined)
}

/**
 * Écoute du canal sur un `pg.Client` dédié (hors pool : un `LISTEN` doit rester sur sa connexion).
 * Si la connexion est perdue (Postgres redémarré, backend terminé), elle est rouverte avec une
 * attente doublée et bornée ; `onReconnected` signale alors à l'appelant qu'il a pu manquer des
 * notifications (resynchronisation). Jamais appelé après la première connexion.
 */
export class PgListenSource implements ListenSource {
  private readonly databaseUrl: string
  private readonly logger: Logger
  private readonly retry: PgListenRetry

  constructor(databaseUrl: string, options: { logger: Logger; retry?: PgListenRetry }) {
    this.databaseUrl = databaseUrl
    this.logger = options.logger
    this.retry = options.retry ?? DEFAULT_RETRY
  }

  async start(handlers: {
    onTable(table: string): void
    onReconnected(): void
  }): Promise<() => Promise<void>> {
    let stopped = false
    let current: pg.Client | undefined
    let timer: NodeJS.Timeout | undefined
    let delayMs = this.retry.initialMs

    /** Ouvre un client qui écoute ; en cas d'échec, il est fermé et l'erreur se propage. */
    const connect = async (): Promise<void> => {
      const client = new pg.Client({ connectionString: this.databaseUrl })
      // Seul `current` compte : un client remplacé ou arrêté ne déclenche plus rien.
      client.on('error', () => {
        lost(client)
      })
      client.on('end', () => {
        lost(client)
      })
      client.on('notification', (message) => {
        if (message.channel === LIVE_CHANNEL && message.payload !== undefined) {
          handlers.onTable(message.payload)
        }
      })
      try {
        await client.connect()
        await client.query(`LISTEN ${LIVE_CHANNEL}`)
      } catch (error) {
        await discard(client)
        throw error
      }
      if (stopped) {
        await discard(client)
        return
      }
      current = client
    }

    const scheduleRetry = (): void => {
      if (stopped) return
      timer = setTimeout(() => {
        timer = undefined
        void reconnect()
      }, delayMs)
    }

    const reconnect = async (): Promise<void> => {
      try {
        await connect()
      } catch {
        this.logger.error('live.listener_lost', { phase: 'retry', nextDelayMs: delayMs })
        delayMs = Math.min(delayMs * 2, this.retry.maxMs)
        scheduleRetry()
        return
      }
      if (stopped) return
      delayMs = this.retry.initialMs
      this.logger.info('live.listener_restored')
      handlers.onReconnected()
    }

    const lost = (client: pg.Client): void => {
      if (stopped || client !== current) return
      current = undefined
      this.logger.error('live.listener_lost', { phase: 'connected', nextDelayMs: delayMs })
      void discard(client)
      scheduleRetry()
    }

    await connect()

    return async () => {
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      const client = current
      current = undefined
      if (client !== undefined) await discard(client)
    }
  }
}
