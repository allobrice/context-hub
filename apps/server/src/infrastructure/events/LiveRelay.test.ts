import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ListenSource, LiveSignal } from '../../application/ports/LiveChanges.ts'
import type { LogFields, Logger } from '../../application/ports/Logger.ts'
import { createPgliteDatabase } from '../../test/pgliteDatabase.ts'
import { createLiveRelay } from './LiveRelay.ts'
import { PgliteListenSource } from './PgliteListenSource.ts'

function fakeLogger(): Logger & { readonly entries: { event: string; fields?: LogFields }[] } {
  const entries: { event: string; fields?: LogFields }[] = []
  return {
    entries,
    info: (event, fields) => entries.push(fields === undefined ? { event } : { event, fields }),
    error: (event, fields) => entries.push(fields === undefined ? { event } : { event, fields }),
  }
}

type Handlers = Parameters<ListenSource['start']>[0]

function fakeSource() {
  let captured: Handlers | undefined
  const stop = vi.fn(() => Promise.resolve())
  const source: ListenSource = {
    start(given) {
      captured = given
      return Promise.resolve(stop)
    },
  }
  const handlers = {
    table(name: string): void {
      captured?.onTable(name)
    },
    reconnected(): void {
      captured?.onReconnected()
    },
  }
  return { source, handlers, stop }
}

describe('createLiveRelay', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('regroupe les tables de la fenêtre en un seul signal, domaines triés', async () => {
    const { source, handlers } = fakeSource()
    const relay = await createLiveRelay(source, { logger: fakeLogger() })
    const received: LiveSignal[] = []
    relay.subscribe((signal) => received.push(signal))
    handlers.table('missions')
    handlers.table('mission_events')
    handlers.table('tags')
    expect(received).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(received).toEqual([{ kind: 'changed', domains: ['contexts', 'missions', 'taxonomy'] }])
  })

  it('traduit le signal « workspace_questions » en domaine questions', async () => {
    const { source, handlers } = fakeSource()
    const relay = await createLiveRelay(source, { logger: fakeLogger() })
    const received: LiveSignal[] = []
    relay.subscribe((signal) => received.push(signal))
    handlers.table('workspace_entries')
    handlers.table('workspace_questions')
    await vi.advanceTimersByTimeAsync(200)
    expect(received).toEqual([{ kind: 'changed', domains: ['journal', 'questions'] }])
  })

  it('ignore une table inconnue et la journalise', async () => {
    const { source, handlers } = fakeSource()
    const logger = fakeLogger()
    const relay = await createLiveRelay(source, { logger })
    const received: LiveSignal[] = []
    relay.subscribe((signal) => received.push(signal))
    handlers.table('inconnue')
    await vi.advanceTimersByTimeAsync(500)
    expect(received).toEqual([])
    expect(logger.entries).toEqual([{ event: 'live.unknown_table', fields: { table: 'inconnue' } }])
  })

  it('émet resync immédiatement à la reconnexion', async () => {
    const { source, handlers } = fakeSource()
    const relay = await createLiveRelay(source, { logger: fakeLogger() })
    const received: LiveSignal[] = []
    relay.subscribe((signal) => received.push(signal))
    handlers.reconnected()
    expect(received).toEqual([{ kind: 'resync' }])
  })

  it('un listener désabonné ne reçoit plus rien ; un listener qui lève n’empêche pas les autres', async () => {
    const { source, handlers } = fakeSource()
    const logger = fakeLogger()
    const relay = await createLiveRelay(source, { windowMs: 10, logger })
    const removed: LiveSignal[] = []
    const kept: LiveSignal[] = []
    const unsubscribe = relay.subscribe((signal) => removed.push(signal))
    relay.subscribe(() => {
      throw new Error('boum')
    })
    relay.subscribe((signal) => kept.push(signal))
    unsubscribe()
    handlers.table('workspaces')
    await vi.advanceTimersByTimeAsync(10)
    expect(removed).toEqual([])
    expect(kept).toEqual([{ kind: 'changed', domains: ['workspaces'] }])
    expect(logger.entries.map((entry) => entry.event)).toEqual(['live.listener_error'])
  })

  it('close() arrête la source', async () => {
    const { source, stop } = fakeSource()
    const relay = await createLiveRelay(source, { logger: fakeLogger() })
    await relay.close()
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('createLiveRelay avec PGlite', () => {
  it('une insertion dans collections produit changed [contexts, taxonomy]', async () => {
    const { client, close } = await createPgliteDatabase()
    const relay = await createLiveRelay(new PgliteListenSource(client), {
      windowMs: 10,
      logger: fakeLogger(),
    })
    try {
      const received = new Promise<LiveSignal>((resolve) => {
        relay.subscribe(resolve)
      })
      await client.exec(
        `INSERT INTO collections (id, name, description, position) VALUES ('c1', 'C1', '', 90)`,
      )
      expect(await received).toEqual({ kind: 'changed', domains: ['contexts', 'taxonomy'] })
    } finally {
      await relay.close()
      await close()
    }
  })
})
