/** Verrou d'instance unique sur un vrai Postgres : deuxième instance refusée, perte détectée. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import pg from 'pg'

import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../test/concurrency/postgresDatabase.ts'
import {
  acquireInstanceLock,
  INSTANCE_LOCK_KEY,
  InstanceAlreadyRunningError,
  type InstanceLock,
} from './instanceLock.ts'

const TIMEOUT = 15_000

let database: PostgresDatabase
const locks: InstanceLock[] = []

beforeEach(async () => {
  database = await createPostgresDatabase()
}, TIMEOUT)

afterEach(async () => {
  await Promise.all(locks.splice(0).map((lock) => lock.release()))
  await database.drop()
}, TIMEOUT)

async function acquire(onLost: (error: Error) => void = () => undefined): Promise<InstanceLock> {
  const lock = await acquireInstanceLock(database.url, { onLost })
  locks.push(lock)
  return lock
}

describe('acquireInstanceLock', { timeout: TIMEOUT }, () => {
  it('refuse une deuxième instance tant que la première tient le verrou', async () => {
    await acquire()
    await expect(acquire()).rejects.toBeInstanceOf(InstanceAlreadyRunningError)
  })

  it('libéré à l’arrêt : une nouvelle instance peut démarrer, sans signaler de perte', async () => {
    const onLost = vi.fn()
    const first = await acquire(onLost)
    await first.release()
    await expect(acquire()).resolves.toBeDefined()
    expect(onLost).not.toHaveBeenCalled()
  })

  it('signale la perte de la connexion du verrou', async () => {
    const onLost = vi.fn()
    await acquire(onLost)
    const admin = new pg.Client({ connectionString: database.url })
    await admin.connect()
    try {
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_locks
         WHERE locktype = 'advisory' AND objid = $1 AND pid <> pg_backend_pid()
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        [INSTANCE_LOCK_KEY],
      )
    } finally {
      await admin.end()
    }
    await vi.waitFor(() => {
      expect(onLost).toHaveBeenCalled()
    })
  })
})
