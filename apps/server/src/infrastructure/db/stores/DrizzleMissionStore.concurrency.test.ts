/**
 * Concurrence RÉELLE des prises de mission (SPEC §8.2, « une seule session gagne ») : chaque `take`
 * tourne dans un worker avec sa propre connexion à une même base Postgres, et tous partent ensemble
 * (voir `test/concurrency/runConcurrently.ts`).
 */
import { asc, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../../test/concurrency/postgresDatabase.ts'
import { failuresOf, runConcurrently } from '../../../test/concurrency/runConcurrently.ts'
import { createMission } from '@context-hub/domain/missions/lifecycle.ts'

import { MISSION_NOW, newMission, readyMission, sessionRef } from '../../../test/missionFixtures.ts'
import {
  isMissionTaskResult,
  type MissionTask,
  type MissionTaskResult,
} from '../../../test/missionWorker.ts'
import { toUserId, unrestrictedViewer } from '../../../application/viewer.ts'
import { openDatabase, type Db } from '../connection.ts'
import { missionDependencies, missionEvents, missions, users } from '../schema.ts'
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

const VIEWER = unrestrictedViewer(toUserId('brice'))
const PREP = { userId: 'brice', userName: 'Brice', sessionLabel: 'prep', repo: null }
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Un prérequis pris par la session `prep`, et une dépendante prête qui l'attend ; `due` : la
 * dépendante est déjà échue (le balayage du `take` la croise).
 */
async function seedPrerequisiteInProgress(due: boolean): Promise<void> {
  const { db, close } = await openDatabase(database.url)
  try {
    await db.insert(users).values({ id: 'brice', name: 'Brice' })
    const store = new DrizzleMissionStore(db)
    const prerequisite = readyMission('contrat-api')
    expect(await store.create(prerequisite.mission, prerequisite.event)).toEqual({
      kind: 'created',
    })
    const createdAt = due ? new Date(MISSION_NOW.getTime() - 15 * DAY_MS) : MISSION_NOW
    const dependent = readyMission('ios', {}, createdAt)
    const found = await store.dependencies(VIEWER, ['contrat-api'])
    expect(await store.create(dependent.mission, dependent.event, found)).toEqual({
      kind: 'created',
    })
    const taken = await store.take({
      viewer: VIEWER,
      target: { slug: 'contrat-api' },
      session: PREP,
      tokenHash: 'hash-prep',
      at: MISSION_NOW,
    })
    expect(taken.kind).toBe('taken')
  } finally {
    await close()
  }
}

const ROUNDS = [1, 2, 3, 4, 5] as const
const IOS = ['perf', 'ios']

/** Ouvre une connexion, crée l'utilisateur des fixtures, puis exécute `seed` avec le store. */
async function withSeedStore(seed: (store: DrizzleMissionStore) => Promise<void>): Promise<void> {
  const { db, close } = await openDatabase(database.url)
  try {
    await db.insert(users).values({ id: 'brice', name: 'Brice' })
    await seed(new DrizzleMissionStore(db))
  } finally {
    await close()
  }
}

async function createReady(
  store: DrizzleMissionStore,
  slug: string,
  dependsOn: string[] = [],
  tags: readonly string[] = ['perf'],
) {
  const { mission, event } = readyMission(slug, { tags })
  const found = await store.dependencies(VIEWER, dependsOn)
  expect(await store.create(mission, event, found)).toEqual({ kind: 'created' })
}

/** Mission à valider (créée par une session, portée équipe). */
async function createDraft(store: DrizzleMissionStore, slug: string) {
  const { mission, event } = createMission(
    newMission(slug),
    { kind: 'session', session: sessionRef('audit-1') },
    MISSION_NOW,
  )
  expect(mission.status).toBe('draft')
  expect(await store.create(mission, event)).toEqual({ kind: 'created' })
}

async function takeAs(store: DrizzleMissionStore, slug: string, session: string) {
  const taken = await store.take({
    viewer: VIEWER,
    target: { slug },
    session: { ...PREP, sessionLabel: session },
    tokenHash: `hash-${session}`,
    at: MISSION_NOW,
  })
  expect(taken.kind).toBe('taken')
}

const WaitersSchema = z.object({ rows: z.array(z.object({ waiting: z.number() })) })

/** Attend que `count` connexions de la base soient bloquées sur un verrou. */
async function waitForLockWaiters(db: Db, count: number): Promise<void> {
  const deadline = Date.now() + 60_000
  for (;;) {
    const { rows } = WaitersSchema.parse(
      await db.execute(
        sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      ),
    )
    if ((rows[0]?.waiting ?? 0) >= count) return
    if (Date.now() > deadline) throw new Error('les prises ne se sont pas bloquées sur le verrou')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** Types et identifiants (ordre d'écriture) des événements d'une mission. */
async function eventsOf(slug: string): Promise<{ id: number; type: string }[]> {
  const { db, close } = await openDatabase(database.url)
  try {
    return await db
      .select({ id: missionEvents.id, type: missionEvents.type })
      .from(missionEvents)
      .where(eq(missionEvents.missionSlug, slug))
      .orderBy(asc(missionEvents.id))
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

  it.each([
    ['à l’heure', false],
    ['échue (croisée par le balayage du take)', true],
  ])(
    'take d’une dépendante %s pendant le complete de son prérequis : prise seulement après le commit',
    async (_label, due) => {
      await seedPrerequisiteInProgress(due)
      const at = new Date(MISSION_NOW.getTime() + 60_000)
      const takes: MissionTask[] = SESSIONS.slice(0, 5).map((session) => ({
        session,
        slug: 'ios',
        at: at.toISOString(),
      }))
      const { db, close } = await openDatabase(database.url)
      const { db: observer, close: closeObserver } = await openDatabase(database.url)
      let running: Promise<unknown[]> = Promise.resolve([])
      try {
        // Le test tient le prérequis (comme un `complete` en cours) : les prises doivent l'attendre.
        await db.transaction(async (tx) => {
          await tx.select().from(missions).where(eq(missions.slug, 'contrat-api')).for('update')
          running = runConcurrently({
            worker: WORKER,
            databaseUrl: database.url,
            tasks: takes,
            isResult: isMissionTaskResult,
          })
          await waitForLockWaiters(observer, takes.length)
          // Le `complete` dans la même transaction (point de sauvegarde) : il verrouille la
          // dépendante pendant que les prises sont bloquées. Un interblocage ferait échouer l'un.
          const completed = await new DrizzleMissionStore(tx).apply({
            viewer: VIEWER,
            slug: 'contrat-api',
            command: {
              type: 'complete',
              result: { summary: 'Fait.', deliverables: [], metrics: [], acceptanceMet: true },
            },
            actor: { kind: 'session', session: PREP },
            tokenHash: 'hash-prep',
            at,
          })
          expect(completed).toMatchObject({
            kind: 'applied',
            unblocked: [{ mission: { slug: 'ios' } }],
          })
        })
        const results = await running
        expect(failuresOf(results)).toEqual([])
        expect(
          outcomes(results)
            .map((result) => (result.outcome === 'taken' ? 'taken' : result.rejection))
            .sort(),
        ).toEqual(['invalid-status', 'invalid-status', 'invalid-status', 'invalid-status', 'taken'])
        // Débloquée par le complete, puis prise : jamais avant la fin du complete.
        expect((await eventsOf('ios')).map((event) => event.type)).toEqual([
          'created',
          'unblocked',
          'taken',
        ])
        const [completedEvent] = (await eventsOf('contrat-api')).filter(
          (event) => event.type === 'completed',
        )
        const [takenEvent] = (await eventsOf('ios')).filter((event) => event.type === 'taken')
        expect(takenEvent?.id).toBeGreaterThan(completedEvent?.id ?? Infinity)
      } finally {
        await closeObserver()
        await close()
      }
    },
    120_000,
  )

  it('deux complete simultanés des deux prérequis d’une dépendante : exactement un unblocked', async () => {
    await withSeedStore(async (store) => {
      for (const round of ROUNDS) {
        await createReady(store, `a-${String(round)}`)
        await createReady(store, `b-${String(round)}`)
        await createReady(store, `d-${String(round)}`, [`a-${String(round)}`, `b-${String(round)}`])
        await takeAs(store, `a-${String(round)}`, `pa-${String(round)}`)
        await takeAs(store, `b-${String(round)}`, `pb-${String(round)}`)
      }
    })
    const at = new Date(MISSION_NOW.getTime() + 60_000).toISOString()
    const tasks: MissionTask[] = ROUNDS.flatMap((round) =>
      ['a', 'b'].map((prefix) => ({
        action: 'complete' as const,
        session: `p${prefix}-${String(round)}`,
        slug: `${prefix}-${String(round)}`,
        at,
      })),
    )
    const results = await runConcurrently({
      worker: WORKER,
      databaseUrl: database.url,
      tasks,
      isResult: isMissionTaskResult,
    })
    expect(failuresOf(results)).toEqual([])
    expect(outcomes(results).map((result) => result.outcome)).toEqual(tasks.map(() => 'applied'))
    for (const round of ROUNDS) {
      const types = (await eventsOf(`d-${String(round)}`)).map((event) => event.type)
      expect(types).toEqual(['created', 'unblocked'])
    }
  }, 120_000)

  it.each([
    ['drop', 'ready'],
    ['reject', 'draft'],
  ] as const)(
    'create avec dependsOn concurrent d’un %s du prérequis : jamais d’erreur de clé étrangère',
    async (action, status) => {
      await withSeedStore(async (store) => {
        for (const round of ROUNDS) {
          const slug = `p-${String(round)}`
          await (status === 'ready' ? createReady(store, slug) : createDraft(store, slug))
        }
      })
      const at = MISSION_NOW.toISOString()
      const tasks: MissionTask[] = ROUNDS.flatMap((round) => [
        { action, session: 'ui', slug: `p-${String(round)}`, at },
        {
          action: 'create' as const,
          session: 'mere',
          slug: `d-${String(round)}`,
          dependsOn: [`p-${String(round)}`],
          at,
        },
      ])
      const results = await runConcurrently({
        worker: WORKER,
        databaseUrl: database.url,
        tasks,
        isResult: isMissionTaskResult,
      })
      expect(failuresOf(results)).toEqual([])
      const { db, close } = await openDatabase(database.url)
      try {
        for (const round of ROUNDS) {
          const of = (kind: string, slug: string) =>
            outcomes(results).find((result) => result.kind === kind && result.slug === slug)
          const created = of('create', `d-${String(round)}`)
          const changed = of(action, `p-${String(round)}`)
          const links = await db
            .select()
            .from(missionDependencies)
            .where(eq(missionDependencies.missionId, `mission-d-${String(round)}`))
          if (created?.outcome === 'created') {
            // Créée d'abord : le rejet est refusé (une mission en dépend), l'abandon passe après.
            expect(links).toHaveLength(1)
            if (action === 'reject') {
              expect(changed).toMatchObject({ outcome: 'refused', rejection: 'has-dependents' })
            } else {
              expect(changed?.outcome).toBe('applied')
              const [createdEvent] = await eventsOf(`d-${String(round)}`)
              const dropped = (await eventsOf(`p-${String(round)}`)).find(
                (event) => event.type === 'dropped',
              )
              expect(dropped?.id).toBeGreaterThan(createdEvent?.id ?? Infinity)
            }
          } else {
            // Abandon ou rejet d'abord : la création est refusée par une règle, jamais par la base.
            expect(changed?.outcome).toBe('applied')
            expect(links).toEqual([])
            expect(['dependency-closed', 'unknown-dependency']).toContain(created?.rejection)
          }
        }
      } finally {
        await close()
      }
    },
    120_000,
  )

  it('take par slug d’une cible tenue : n’a encore rien balayé (aucun interblocage entre deux prises)', async () => {
    await withSeedStore(async (store) => {
      for (const slug of ['echue-x', 'echue-y']) {
        await createReady(store, slug)
        await takeAs(store, slug, `prep-${slug}`)
      }
    })
    // Réservations échues : le balayage de la prise de Y croiserait X.
    const at = new Date(MISSION_NOW.getTime() + 60 * 60_000).toISOString()
    const { db, close } = await openDatabase(database.url)
    const { db: observer, close: closeObserver } = await openDatabase(database.url)
    let running: Promise<unknown[]> = Promise.resolve([])
    try {
      // Le test joue la session B : son balayage tient Y pendant que A prend Y par slug.
      await db.transaction(async (tx) => {
        await tx.select().from(missions).where(eq(missions.slug, 'echue-y')).for('update')
        running = runConcurrently({
          worker: WORKER,
          databaseUrl: database.url,
          tasks: [{ session: 'web-a', slug: 'echue-y', at }],
          isResult: isMissionTaskResult,
        })
        await waitForLockWaiters(observer, 1)
        // B veut maintenant X, sa propre cible : A, bloquée sur Y, ne doit pas la tenir (sinon
        // A attend B et B attend A : Postgres annule l'une des deux).
        const free = await tx
          .select({ id: missions.id })
          .from(missions)
          .where(eq(missions.slug, 'echue-x'))
          .for('update', { skipLocked: true })
        expect(free).toHaveLength(1)
      })
      const results = await running
      expect(failuresOf(results)).toEqual([])
      expect(outcomes(results)).toMatchObject([{ outcome: 'taken', slug: 'echue-y' }])
    } finally {
      await closeObserver()
      await close()
    }
  }, 120_000)

  it.each([
    ['passe à la suivante', true, { outcome: 'taken', slug: 'suivante' }],
    ['file vide sans autre mission', false, { outcome: 'empty' }],
  ] as const)(
    'next : prérequis rouvert entre la sélection et son verrou → %s, jamais un refus',
    async (_label, withNext, expected) => {
      await withSeedStore(async (store) => {
        await createReady(store, 'contrat-api')
        await takeAs(store, 'contrat-api', 'prep')
        const done = await store.apply({
          viewer: VIEWER,
          slug: 'contrat-api',
          command: {
            type: 'complete',
            result: { summary: 'Fait.', deliverables: [], metrics: [], acceptanceMet: true },
          },
          actor: { kind: 'session', session: PREP },
          tokenHash: 'hash-prep',
          at: MISSION_NOW,
        })
        expect(done.kind).toBe('applied')
        // Prérequis déjà terminé : la dépendante est prête, hors attente, et passe la première. Le
        // tag `ios` écarte le prérequis rouvert (prêt à nouveau) de la prise.
        await createReady(store, 'dependante', ['contrat-api'], IOS)
        if (withNext) await createReady(store, 'suivante', [], IOS)
      })
      const at = new Date(MISSION_NOW.getTime() + 60_000)
      const { db, close } = await openDatabase(database.url)
      const { db: observer, close: closeObserver } = await openDatabase(database.url)
      let running: Promise<unknown[]> = Promise.resolve([])
      try {
        await db.transaction(async (tx) => {
          await tx.select().from(missions).where(eq(missions.slug, 'contrat-api')).for('update')
          running = runConcurrently({
            worker: WORKER,
            databaseUrl: database.url,
            tasks: [{ session: 'web-1', slug: null, tags: IOS, at: at.toISOString() }],
            isResult: isMissionTaskResult,
          })
          // `next` a choisi la dépendante et attend le verrou de son prérequis : on le rouvre.
          await waitForLockWaiters(observer, 1)
          const reopened = await new DrizzleMissionStore(tx).apply({
            viewer: VIEWER,
            slug: 'contrat-api',
            command: { type: 'reopen' },
            actor: { kind: 'human', userId: 'brice' },
            tokenHash: null,
            at,
          })
          expect(reopened.kind).toBe('applied')
        })
        const results = await running
        expect(failuresOf(results)).toEqual([])
        expect(outcomes(results)).toMatchObject([expected])
        expect((await eventsOf('dependante')).map((event) => event.type)).toEqual(['created'])
      } finally {
        await closeObserver()
        await close()
      }
    },
    120_000,
  )
})
