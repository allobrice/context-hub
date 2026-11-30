/**
 * Concurrence RÉELLE des prises de mission (SPEC §8.2, « une seule session gagne ») : chaque `take`
 * tourne dans un worker avec sa propre connexion à une même base Postgres, et tous partent ensemble
 * (voir `test/concurrency/runConcurrently.ts`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../../test/concurrency/postgresDatabase.ts'
import { failuresOf, runConcurrently } from '../../../test/concurrency/runConcurrently.ts'
import { MISSION_NOW, readyMission } from '../../../test/missionFixtures.ts'
import {
  isMissionTaskResult,
  type MissionTask,
  type MissionTaskResult,
} from '../../../test/missionWorker.ts'
import { openDatabase } from '../connection.ts'
import { users } from '../schema.ts'
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'

const WORKER = new URL('../../../test/missionWorker.ts', import.meta.url)
const SESSIONS = Array.from({ length: 10 }, (_, index) => `web-${String(index + 1)}`)

let database: PostgresDatabase

async function seedMissions(slugs: readonly string[]): Promise<void> {
  const { db, close } = await openDatabase(database.url)
  try {
    await db.insert(users).values({ id: 'brice', name: 'Brice' })
    const store = new DrizzleMissionStore(db)
    for (const slug of slugs) {
      const { mission, event } = readyMission(slug)
      await store.create(mission, event)
    }
  } finally {
    await close()
  }
}

function takeTogether(slug: string | null) {
  const tasks: MissionTask[] = SESSIONS.map((session) => ({
    session,
    slug,
    at: MISSION_NOW.toISOString(),
  }))
  return runConcurrently({
    worker: WORKER,
    databaseUrl: database.url,
    tasks,
    isResult: isMissionTaskResult,
  })
}

function outcomes(results: readonly unknown[]): MissionTaskResult[] {
  return results.filter(isMissionTaskResult)
}

beforeEach(async () => {
  database = await createPostgresDatabase()
})

afterEach(() => database.drop())

describe('DrizzleMissionStore en concurrence (workers, une connexion chacun)', () => {
  it('10 take simultanés sur la même mission : exactement 1 succès', async () => {
    await seedMissions(['lcp-home'])
    const results = await takeTogether('lcp-home')
    expect(failuresOf(results)).toEqual([])
    const taken = outcomes(results).filter((result) => result.outcome === 'taken')
    const refused = outcomes(results).filter((result) => result.outcome === 'refused')
    expect(taken).toHaveLength(1)
    expect(refused).toHaveLength(9)
  }, 120_000)

  it('10 next simultanés sur 3 missions prêtes : 3 succès distincts, 7 « file vide »', async () => {
    await seedMissions(['mission-a', 'mission-b', 'mission-c'])
    const results = await takeTogether(null)
    expect(failuresOf(results)).toEqual([])
    const taken = outcomes(results).filter((result) => result.outcome === 'taken')
    expect(taken.map((result) => result.slug).sort()).toEqual([
      'mission-a',
      'mission-b',
      'mission-c',
    ])
    expect(outcomes(results).filter((result) => result.outcome === 'empty')).toHaveLength(7)
  }, 120_000)
})
