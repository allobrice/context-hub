/**
 * Concurrence RÉELLE des publications : la vérification optimiste (version publiée attendue) est
 * faite sous verrou de ligne. Chaque `publish` tourne dans un worker avec sa propre connexion à une
 * même base Postgres, et tous partent ensemble (voir `test/concurrency/runConcurrently.ts`). Sans
 * verrou, plusieurs publications liraient la même version et la seconde échouerait sur la clé
 * primaire de `context_versions` au lieu d'un conflit de version (409).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { toContextId } from '@context-hub/domain/context/types.ts'

import { toUserId, unrestrictedViewer } from '../../../application/viewer.ts'
import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../../test/concurrency/postgresDatabase.ts'
import { failuresOf, runConcurrently } from '../../../test/concurrency/runConcurrently.ts'
import { CONCURRENT_CONTEXT, isContextTaskResult } from '../../../test/contextWorker.ts'
import { openDatabase } from '../connection.ts'
import { users } from '../schema.ts'
import { PgSearchIndex } from '../search/PgSearchIndex.ts'
import { DrizzleContextStore } from './DrizzleContextStore.ts'

const WORKER = new URL('../../../test/contextWorker.ts', import.meta.url)
const AT = '2026-11-23T10:05:00.000Z'

let database: PostgresDatabase

beforeEach(async () => {
  database = await createPostgresDatabase()
  const { db, close } = await openDatabase(database.url)
  try {
    await db.insert(users).values({ id: 'brice', name: 'Brice' })
    const clock = { now: () => new Date(CONCURRENT_CONTEXT.draftUpdatedAt) }
    await new DrizzleContextStore(db, new PgSearchIndex(), clock).create({
      id: toContextId(CONCURRENT_CONTEXT.id),
      metadata: CONCURRENT_CONTEXT.metadata,
      draft: {
        number: 1,
        content: 'Brouillon relu',
        note: 'Initial',
        authorId: toUserId('brice'),
        tokenEstimate: 3,
      },
      at: new Date(CONCURRENT_CONTEXT.draftUpdatedAt),
    })
  } finally {
    await close()
  }
})

afterEach(() => database.drop())

describe('DrizzleContextStore en concurrence (workers, une connexion chacun)', () => {
  it('10 publish simultanés du même brouillon : 1 publication, 9 conflits de version', async () => {
    const results = await runConcurrently({
      worker: WORKER,
      databaseUrl: database.url,
      tasks: Array.from({ length: 10 }, (_, index) => ({
        session: `web-${String(index)}`,
        at: AT,
      })),
      isResult: isContextTaskResult,
    })
    expect(failuresOf(results)).toEqual([])
    const outcomes = results.filter(isContextTaskResult).map((result) => result.outcome)
    expect(outcomes.filter((outcome) => outcome === 'published')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === 'conflict')).toHaveLength(9)

    const { db, close } = await openDatabase(database.url)
    try {
      const store = new DrizzleContextStore(db, new PgSearchIndex(), { now: () => new Date(AT) })
      const detail = await store.find(unrestrictedViewer(toUserId('brice')), CONCURRENT_CONTEXT.id)
      expect(detail?.history.map((version) => version.number)).toEqual([1])
      expect(detail?.context.draft).toBeNull()
    } finally {
      await close()
    }
  }, 120_000)
})
