import type { LiveDomain } from '@mnemo/domain/live/events.ts'

import type { ListenSource, LiveChanges, LiveSignal } from '../../application/ports/LiveChanges.ts'
import type { Logger } from '../../application/ports/Logger.ts'
import { LIVE_SIGNALS, LIVE_TABLES } from './liveTables.ts'

const DEFAULT_WINDOW_MS = 200

/**
 * Relais : traduit les noms de table reçus en domaines, les regroupe sur une fenêtre (la minuterie
 * est armée au premier changement) et émet un seul signal `changed`. Une reconnexion de la source
 * émet `resync` aussitôt (des notifications ont pu être perdues).
 */
export async function createLiveRelay(
  source: ListenSource,
  options: { windowMs?: number; logger: Logger },
): Promise<LiveChanges> {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const { logger } = options
  const listeners = new Set<(signal: LiveSignal) => void>()
  const pending = new Set<LiveDomain>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function emit(signal: LiveSignal): void {
    for (const listener of listeners) {
      try {
        listener(signal)
      } catch {
        logger.error('live.listener_error')
      }
    }
  }

  function flush(): void {
    timer = undefined
    const domains = [...pending].sort()
    pending.clear()
    emit({ kind: 'changed', domains })
  }

  const stop = await source.start({
    onTable(table) {
      const domains = Object.hasOwn(LIVE_TABLES, table)
        ? LIVE_TABLES[table]
        : Object.hasOwn(LIVE_SIGNALS, table)
          ? LIVE_SIGNALS[table]
          : undefined
      if (domains === undefined) {
        logger.info('live.unknown_table', { table })
        return
      }
      for (const domain of domains) pending.add(domain)
      timer ??= setTimeout(flush, windowMs)
    },
    onReconnected() {
      emit({ kind: 'resync' })
    },
  })

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async close() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending.clear()
      listeners.clear()
      await stop()
    },
  }
}
