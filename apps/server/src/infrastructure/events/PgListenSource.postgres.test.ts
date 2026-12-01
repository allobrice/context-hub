/**
 * Écoute `LISTEN` dédiée sur un vrai Postgres : notification d'une autre connexion, reprise après
 * `pg_terminate_backend` du listener, arrêt sans reconnexion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import pg from 'pg'

import type { Logger } from '../../application/ports/Logger.ts'
import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../test/concurrency/postgresDatabase.ts'
import { openDatabase } from '../db/connection.ts'
import { PgListenSource } from './PgListenSource.ts'

const RETRY = { initialMs: 20, maxMs: 100 }
const TIMEOUT = 10_000

let database: PostgresDatabase
let writer: pg.Client
let logger: Logger
const stops: (() => Promise<void>)[] = []
let errorEvents: string[] = []

function createLogger(): Logger {
  return {
    info: () => undefined,
    error: (event) => {
      errorEvents.push(event)
    },
  }
}

beforeEach(async () => {
  database = await createPostgresDatabase()
  await (await openDatabase(database.url)).close()
  writer = new pg.Client({ connectionString: database.url })
  await writer.connect()
  errorEvents = []
  logger = createLogger()
})

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await writer.end()
  await database.drop()
})

async function startSource(
  handlers: { onTable(t: string): void; onReconnected(): void },
  retry = RETRY,
) {
  const source = new PgListenSource(database.url, { logger, retry })
  const stop = await source.start(handlers)
  stops.push(stop)
  return stop
}

async function writeCollection(name: string): Promise<void> {
  await writer.query(
    `INSERT INTO collections (id, name, description, system, position) VALUES ($1, $1, '', false, 1)`,
    [name],
  )
}

async function listenerPids(): Promise<number[]> {
  const { rows } = await writer.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity WHERE query ILIKE 'LISTEN%' AND datname = current_database() AND pid <> pg_backend_pid()`,
  )
  return rows.map((row) => row.pid)
}

describe('PgListenSource', () => {
  it("relaye l'écriture d'une autre connexion, sans onReconnected à la première connexion", async () => {
    const onTable = vi.fn()
    const onReconnected = vi.fn()
    await startSource({ onTable, onReconnected })
    await writeCollection('a')
    await vi.waitFor(
      () => {
        expect(onTable).toHaveBeenCalledWith('collections')
      },
      {
        timeout: TIMEOUT,
      },
    )
    expect(onReconnected).not.toHaveBeenCalled()
  })

  it('se reconnecte après pg_terminate_backend, appelle onReconnected puis reçoit à nouveau', async () => {
    const onTable = vi.fn()
    const onReconnected = vi.fn()
    await startSource({ onTable, onReconnected })
    const [pid] = await listenerPids()
    expect(pid).toBeDefined()
    await writer.query('SELECT pg_terminate_backend($1)', [pid])
    await vi.waitFor(
      () => {
        expect(onReconnected).toHaveBeenCalledTimes(1)
      },
      { timeout: TIMEOUT },
    )
    expect(errorEvents).toContain('live.listener_lost')
    await writeCollection('b')
    await vi.waitFor(
      () => {
        expect(onTable).toHaveBeenCalledWith('collections')
      },
      {
        timeout: TIMEOUT,
      },
    )
    expect(onReconnected).toHaveBeenCalledTimes(1)
  })

  it("l'arrêt ferme le client et ne se reconnecte plus", async () => {
    const onTable = vi.fn()
    const onReconnected = vi.fn()
    const stop = await startSource({ onTable, onReconnected })
    expect(await listenerPids()).toHaveLength(1)
    await stop()
    await vi.waitFor(
      async () => {
        expect(await listenerPids()).toHaveLength(0)
      },
      { timeout: TIMEOUT },
    )
    await writeCollection('c')
    await new Promise((resolve) => setTimeout(resolve, RETRY.maxMs * 2))
    expect(await listenerPids()).toHaveLength(0)
    expect(onTable).not.toHaveBeenCalled()
    expect(onReconnected).not.toHaveBeenCalled()
  })

  it("l'arrêt pendant une nouvelle tentative en attente l'annule", async () => {
    const onTable = vi.fn()
    const onReconnected = vi.fn()
    const retry = { initialMs: 1_000, maxMs: 1_000 }
    const stop = await startSource({ onTable, onReconnected }, retry)
    const [pid] = await listenerPids()
    await writer.query('SELECT pg_terminate_backend($1)', [pid])
    await vi.waitFor(
      () => {
        expect(errorEvents).toContain('live.listener_lost')
      },
      { timeout: TIMEOUT },
    )
    // La nouvelle tentative est en attente (1 s) : on l'arrête bien avant son échéance.
    await stop()
    await new Promise((resolve) => setTimeout(resolve, retry.initialMs * 2))
    expect(await listenerPids()).toHaveLength(0)
    expect(onReconnected).not.toHaveBeenCalled()
  })
})
