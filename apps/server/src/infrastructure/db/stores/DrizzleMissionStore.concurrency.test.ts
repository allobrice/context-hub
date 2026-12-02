/**
 * Concurrence RÉELLE des prises de mission (SPEC §8.2, « une seule session gagne ») : chaque `take`
 * tourne dans un worker avec sa propre connexion à une même base Postgres, et tous partent ensemble
 * (voir `test/concurrency/runConcurrently.ts`).
 */
import { and, eq } from 'drizzle-orm'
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
import { toUserId } from '../../../application/viewer.ts'
import { openDatabase } from '../connection.ts'
import { missionEvents, users } from '../schema.ts'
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

/**
 * Un prérequis pris par la session `prep`, et une dépendante prête qui l'attend.
 */
async function seedPrerequisiteInProgress(): Promise<void> {
  const { db, close } = await openDatabase(database.url)
  try {
    await db.insert(users).values({ id: 'brice', name: 'Brice' })
    const store = new DrizzleMissionStore(db)
    const prerequisite = readyMission('contrat-api')
    await store.create(prerequisite.mission, prerequisite.event)
    const dependent = readyMission('ios')
    await store.create(dependent.mission, dependent.event, [prerequisite.mission.id])
    const taken = await store.take({
      viewer: { userId: toUserId('brice') },
      target: { slug: 'contrat-api' },
      session: { userId: 'brice', userName: 'Brice', sessionLabel: 'prep', repo: null },
      tokenHash: 'hash-prep',
      at: MISSION_NOW,
    })
    expect(taken.kind).toBe('taken')
  } finally {
    await close()
  }
}

/** Identifiant (ordre d'écriture) du premier événement `type` de la mission `slug`, ou null. */
async function eventId(slug: string, type: 'completed' | 'taken'): Promise<number | null> {
  const { db, close } = await openDatabase(database.url)
  try {
    const [row] = await db
      .select({ id: missionEvents.id })
      .from(missionEvents)
      .where(and(eq(missionEvents.missionSlug, slug), eq(missionEvents.type, type)))
    return row?.id ?? null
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

  it('take d’une dépendante pendant le complete de son prérequis : jamais prise avant la fin', async () => {
    await seedPrerequisiteInProgress()
    const at = new Date(MISSION_NOW.getTime() + 60_000).toISOString()
    const tasks: MissionTask[] = [
      { action: 'complete', session: 'prep', slug: 'contrat-api', at },
      ...SESSIONS.slice(0, 5).map((session) => ({ session, slug: 'ios', at })),
      ...SESSIONS.slice(5).map((session) => ({ session, slug: null, at })),
    ]
    const results = await runConcurrently({
      worker: WORKER,
      databaseUrl: database.url,
      tasks,
      isResult: isMissionTaskResult,
    })
    // Aucun interblocage, aucune erreur : l'ordre des verrous est le même partout.
    expect(failuresOf(results)).toEqual([])
    const all = outcomes(results)
    expect(all.find((result) => result.kind === 'complete')?.outcome).toBe('applied')
    const takes = all.filter((result) => result.kind === 'take')
    const taken = takes.filter((result) => result.outcome === 'taken')
    expect(taken.length).toBeLessThanOrEqual(1)
    for (const result of takes.filter((each) => each.outcome === 'refused')) {
      expect(['prerequisites-pending', 'invalid-status']).toContain(result.rejection)
    }
    if (taken.length === 1) {
      const completed = await eventId('contrat-api', 'completed')
      const takenAt = await eventId('ios', 'taken')
      expect(completed).not.toBeNull()
      // Écrit après la validation du complete : jamais prise pendant que le prérequis est ouvert.
      expect(takenAt ?? 0).toBeGreaterThan(completed ?? Infinity)
    }
  }, 120_000)
})
