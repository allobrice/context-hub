/**
 * Purge d'un lot clos dans le store : refus tant qu'une mission est vivante, suppression des
 * dépendances puis des missions (tags en cascade), événements `purged` conservés, missions
 * invisibles du viewer intactes.
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  MISSION_NOW,
  readyMission,
  sessionRef,
  type newMission,
} from '../../../test/missionFixtures.ts'
import {
  BRICE,
  CAMILLE,
  createTestDatabase,
  type TestDatabase,
} from '../../../test/testDatabase.ts'
import { missionDependencies, missions, missionTags } from '../schema.ts'
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'

const MINUTE = 60 * 1000
const later = (minutes: number) => new Date(MISSION_NOW.getTime() + minutes * MINUTE)
const HUMAN = { kind: 'human', userId: 'brice' } as const
const BATCH = 'batch-perf'
const RESULT = { summary: 'Fait.', deliverables: [], metrics: [], acceptanceMet: true }

let database: TestDatabase
let store: DrizzleMissionStore

beforeEach(async () => {
  database = await createTestDatabase({ demoMissions: false })
  store = new DrizzleMissionStore(database.db)
})

afterEach(() => database.close())

async function seed(
  slug: string,
  prerequisites: readonly string[] = [],
  overrides: Parameters<typeof newMission>[1] = {},
) {
  const { mission, event } = readyMission(slug, overrides)
  const rows = await store.dependencies(BRICE, prerequisites)
  const created = await store.create(mission, event, rows)
  expect(created).toEqual({ kind: 'created' })
}

async function complete(slug: string, at = later(5)) {
  const session = sessionRef(`s-${slug}`)
  const taken = await store.take({
    viewer: BRICE,
    target: { slug },
    session,
    tokenHash: `hash-${slug}`,
    at: new Date(at.getTime() - MINUTE),
  })
  expect(taken.kind).toBe('taken')
  const applied = await store.apply({
    viewer: BRICE,
    slug,
    command: { type: 'complete', result: RESULT },
    actor: { kind: 'session', session },
    tokenHash: `hash-${slug}`,
    at,
  })
  expect(applied.kind).toBe('applied')
}

async function drop(slug: string) {
  const applied = await store.apply({
    viewer: BRICE,
    slug,
    command: { type: 'drop', reason: 'Obsolète' },
    actor: HUMAN,
    tokenHash: null,
    at: later(1),
  })
  expect(applied.kind).toBe('applied')
}

const purge = (batchId = BATCH, viewer = BRICE) =>
  store.purgeBatch({ viewer, batchId, userId: viewer.userId, at: later(10) })

describe('DrizzleMissionStore : purgeBatch', () => {
  it('refuse un lot dont une mission est vivante, sans rien supprimer', async () => {
    await seed('contrat')
    await seed('app')
    await complete('contrat')
    expect(await purge()).toMatchObject({
      kind: 'refused',
      verdict: { reason: 'batch-not-closed', living: 1, status: 'ready' },
    })
    expect(await store.findBySlug(BRICE, 'contrat')).not.toBeNull()
    expect(await store.findBySlug(BRICE, 'app')).not.toBeNull()
  })

  it('lot inconnu, ou sans mission visible : not-found', async () => {
    await seed('perso', [], { scope: { kind: 'personal', owner: 'camille' } })
    expect(await purge('batch-inconnu')).toEqual({ kind: 'not-found' })
    expect(await purge(BATCH)).toEqual({ kind: 'not-found' })
  })

  it('purge un lot clos avec dépendances internes et tags, et garde un événement purged par mission', async () => {
    await seed('contrat')
    await seed('app', ['contrat'])
    await seed('ios', ['app'])
    await complete('contrat', later(5))
    await complete('app', later(6))
    await drop('ios')
    const before = await Promise.all(
      ['contrat', 'app', 'ios'].map((slug) => store.findBySlug(BRICE, slug)),
    )
    const ids = before.flatMap((mission) => (mission === null ? [] : [mission.id]))
    expect(ids).toHaveLength(3)

    const result = await purge()
    expect(result.kind).toBe('purged')
    if (result.kind !== 'purged') return
    expect(result.events.map((event) => event.type)).toEqual(['purged', 'purged', 'purged'])
    expect(result.events.map((event) => event.missionSlug).sort()).toEqual([
      'app',
      'contrat',
      'ios',
    ])

    expect(await database.db.select().from(missions)).toEqual([])
    expect(await database.db.select().from(missionDependencies)).toEqual([])
    expect(await database.db.select().from(missionTags)).toEqual([])
    for (const id of ids) {
      const events = await store.events(id)
      expect(events.at(-1)).toMatchObject({ type: 'purged', actor: { userId: 'brice' } })
      expect(events[0]?.type).toBe('created')
    }
    expect(await store.batchOrigin(BRICE, BATCH)).toBeNull()
  })

  it('laisse intactes les missions invisibles du même lot, et ne bloque pas dessus', async () => {
    await seed('visible')
    await complete('visible')
    await seed('perso-camille', [], { scope: { kind: 'personal', owner: 'camille' } })
    expect((await purge()).kind).toBe('purged')
    expect(await store.findBySlug(BRICE, 'visible')).toBeNull()
    expect(await store.findBySlug(CAMILLE, 'perso-camille')).not.toBeNull()
    expect(
      await database.db.select().from(missions).where(eq(missions.slug, 'perso-camille')),
    ).toHaveLength(1)
  })

  it('un lot dont seule la mission d’un autre est vivante et invisible reste purgeable', async () => {
    await seed('visible')
    await drop('visible')
    await seed('perso-camille', [], { scope: { kind: 'personal', owner: 'camille' } })
    expect((await purge()).kind).toBe('purged')
  })
})
