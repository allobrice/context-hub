/**
 * Suppression d'un workspace fermé face à un `reopen` concurrent, sur un vrai Postgres (deux
 * connexions) : un `reopen` n'est qu'un UPDATE du statut de la mission, sans verrou sur la ligne du
 * workspace. La suppression verrouille donc les missions rattachées avant de les compter.
 */
import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { toUserId, unrestrictedViewer } from '../../../application/viewer.ts'
import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../../test/concurrency/postgresDatabase.ts'
import { MISSION_NOW, readyMission } from '../../../test/missionFixtures.ts'
import { openDatabase, type Db } from '../connection.ts'
import { missions, users, workspaceEntries, workspaces } from '../schema.ts'
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'
import { DrizzleWorkspaceStore } from './DrizzleWorkspaceStore.ts'

const VIEWER = unrestrictedViewer(toUserId('brice'))
const WORKSPACE = 'ws-ferme'

let database: PostgresDatabase

beforeEach(async () => {
  database = await createPostgresDatabase()
})

afterEach(() => database.drop())

const WaitersSchema = z.object({ rows: z.array(z.object({ waiting: z.number() })) })

/** Attend que `count` connexions de la base soient bloquées sur un verrou. */
async function waitForLockWaiters(db: Db, count: number): Promise<void> {
  const deadline = Date.now() + 30_000
  for (;;) {
    const { rows } = WaitersSchema.parse(
      await db.execute(
        sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      ),
    )
    if ((rows[0]?.waiting ?? 0) >= count) return
    if (Date.now() > deadline) throw new Error('la suppression ne s’est pas bloquée sur le verrou')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('DrizzleWorkspaceStore : delete face à un reopen', () => {
  it('reopen en vol sur une mission close : elle est comptée vivante, refus, rien détaché', async () => {
    const { db, close } = await openDatabase(database.url)
    const { db: other, close: closeOther } = await openDatabase(database.url)
    const { db: observer, close: closeObserver } = await openDatabase(database.url)
    try {
      await db.insert(users).values({ id: 'brice', name: 'Brice' })
      const at = MISSION_NOW.toISOString()
      await db.insert(workspaces).values({
        id: WORKSPACE,
        slug: 'ferme',
        title: 'Fermé',
        goal: 'Objectif',
        status: 'closed',
        createdBy: 'brice',
        createdAt: at,
        lastActivityAt: at,
        closedAt: at,
        closedBy: 'brice',
      })
      const missionStore = new DrizzleMissionStore(db)
      const { mission, event } = readyMission('rouverte', { workspaceId: WORKSPACE })
      expect(await missionStore.create(mission, event, [])).toEqual({ kind: 'created' })
      const dropped = await missionStore.apply({
        viewer: VIEWER,
        slug: 'rouverte',
        command: { type: 'drop', reason: 'Obsolète' },
        actor: { kind: 'human', userId: 'brice' },
        tokenHash: null,
        at: new Date(MISSION_NOW.getTime() + 60_000),
      })
      expect(dropped.kind).toBe('applied')

      let deletion: ReturnType<DrizzleWorkspaceStore['delete']> = Promise.resolve({
        kind: 'not-found',
      })
      await other.transaction(async (tx) => {
        // Le reopen détient le verrou de la ligne de mission sans toucher à celle du workspace.
        const reopened = await new DrizzleMissionStore(tx).apply({
          viewer: VIEWER,
          slug: 'rouverte',
          command: { type: 'reopen' },
          actor: { kind: 'human', userId: 'brice' },
          tokenHash: null,
          at: new Date(MISSION_NOW.getTime() + 120_000),
        })
        expect(reopened.kind).toBe('applied')
        deletion = new DrizzleWorkspaceStore(db).delete(WORKSPACE)
        await waitForLockWaiters(observer, 1)
      })

      expect(await deletion).toEqual({
        kind: 'refused',
        verdict: { ok: false, reason: 'workspace-has-live-missions', live: 1 },
      })
      const [row] = await db.select().from(missions).where(eq(missions.slug, 'rouverte'))
      expect(row?.status).toBe('ready')
      expect(row?.workspaceId).toBe(WORKSPACE)
      expect(await db.select().from(workspaces).where(eq(workspaces.id, WORKSPACE))).toHaveLength(1)
      expect(await db.select().from(workspaceEntries)).toEqual([])
    } finally {
      await closeObserver()
      await closeOther()
      await close()
    }
  }, 60_000)
})
