/**
 * Support de test : base Postgres en processus (PGlite), migrée et seedée avec les fixtures, horloge
 * figée sur le « maintenant » des maquettes. Seul `src/test/` assemble l'infrastructure pour les tests.
 */
import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'

import { DEMO_NOW } from '@context-hub/domain/fixtures/now.ts'

import type { Clock } from '../application/ports/Clock.ts'
import { toUserId, type Viewer, unrestrictedViewer } from '../application/viewer.ts'
import type { Db } from '../infrastructure/db/connection.ts'
import { PgSearchIndex } from '../infrastructure/db/search/PgSearchIndex.ts'
import { users } from '../infrastructure/db/schema.ts'
import { seedDemoData } from '../infrastructure/db/seed/seedDemoData.ts'
import { DrizzleContextStore } from '../infrastructure/db/stores/DrizzleContextStore.ts'
import { DrizzleMcpReadLog } from '../infrastructure/db/stores/DrizzleMcpReadLog.ts'
import { DrizzleMissionStore } from '../infrastructure/db/stores/DrizzleMissionStore.ts'
import { DrizzleTaxonomyStore } from '../infrastructure/db/stores/DrizzleTaxonomyStore.ts'
import { DrizzleUiSessionStore } from '../infrastructure/db/stores/DrizzleUiSessionStore.ts'
import { DrizzleUserStore } from '../infrastructure/db/stores/DrizzleUserStore.ts'
import { createPgliteDatabase, type QueryCapture } from './pgliteDatabase.ts'

/** Jeton du seed de test : connu des tests, jamais utilisé hors d'une base de test. */
export const TEST_TOKEN = 'chub_test-token-for-in-memory-databases-only'

export const BRICE: Viewer = unrestrictedViewer(toUserId('brice'))
export const CAMILLE: Viewer = unrestrictedViewer(toUserId('camille'))

export interface TestDatabase {
  readonly db: Db
  /** Client PGlite brut (ex. `listen`). */
  readonly client: PGlite
  /** Enregistre le SQL émis (voir `QueryCapture`). */
  readonly captureQueries: () => QueryCapture
  readonly clock: Clock
  readonly searchIndex: PgSearchIndex
  readonly contexts: DrizzleContextStore
  readonly taxonomy: DrizzleTaxonomyStore
  readonly users: DrizzleUserStore
  readonly uiSessions: DrizzleUiSessionStore
  readonly mcpReads: DrizzleMcpReadLog
  readonly missions: DrizzleMissionStore
  readonly close: () => Promise<void>
}

export interface TestDatabaseOptions {
  readonly seed?: boolean
  /** Horloge injectée (ex. `ManualClock`) ; défaut : figée sur `DEMO_NOW`. */
  readonly clock?: Clock
  /** Missions de démo (défaut : oui) ; `false` pour partir d'une file vide. */
  readonly demoMissions?: boolean
}

export async function createTestDatabase({
  seed = true,
  clock: injected,
  demoMissions = true,
}: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const clock: Clock = injected ?? { now: () => new Date(DEMO_NOW) }
  const searchIndex = new PgSearchIndex()
  const now = clock.now()
  const { db, client, captureQueries, close } = await createPgliteDatabase(
    seed
      ? {
          // Le seed est déterministe pour ces options : construit une fois, puis restauré.
          key: JSON.stringify({ now: now.toISOString(), demoMissions }),
          build: async (fresh) => {
            await seedDemoData(fresh, {
              now,
              searchIndex,
              token: TEST_TOKEN,
              missions: demoMissions,
            })
          },
        }
      : undefined,
  )
  return {
    db,
    client,
    captureQueries,
    clock,
    searchIndex,
    contexts: new DrizzleContextStore(db, searchIndex, clock),
    taxonomy: new DrizzleTaxonomyStore(db, searchIndex),
    users: new DrizzleUserStore(db),
    uiSessions: new DrizzleUiSessionStore(db),
    mcpReads: new DrizzleMcpReadLog(db),
    missions: new DrizzleMissionStore(db),
    close,
  }
}

/** Renomme un utilisateur seedé : pour tester un nom affiché différent de l'identifiant. */
export async function renameUser(
  database: TestDatabase,
  userId: string,
  name: string,
): Promise<void> {
  await database.db.update(users).set({ name }).where(eq(users.id, userId))
}
