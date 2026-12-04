/**
 * Suppression d'un workspace fermé dans le store : refus tant qu'il est ouvert ou qu'une mission
 * vivante y est rattachée, suppression de tout ce qui le référence (clés étrangères sans cascade),
 * missions closes détachées et conservées.
 */
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MISSION_NOW, readyMission } from '../../../test/missionFixtures.ts'
import { BRICE, createTestDatabase, type TestDatabase } from '../../../test/testDatabase.ts'
import {
  contexts,
  missions,
  workspaceClaims,
  workspaceEntries,
  workspaceLinkedContexts,
  workspaceMembers,
  workspaceParticipants,
  workspaces,
} from '../schema.ts'
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'
import { DrizzleWorkspaceStore } from './DrizzleWorkspaceStore.ts'

const CLOSED = 'ws-upgrade-node-24'
const OPEN = 'ws-migration-auth'

let database: TestDatabase
let store: DrizzleWorkspaceStore
let missionStore: DrizzleMissionStore

beforeEach(async () => {
  database = await createTestDatabase({ demoMissions: false })
  store = new DrizzleWorkspaceStore(database.db)
  missionStore = new DrizzleMissionStore(database.db)
})

afterEach(() => database.close())

async function attach(slug: string, workspaceId: string) {
  const { mission, event } = readyMission(slug, { workspaceId })
  expect(await missionStore.create(mission, event, [])).toEqual({ kind: 'created' })
}

async function drop(slug: string) {
  const applied = await missionStore.apply({
    viewer: BRICE,
    slug,
    command: { type: 'drop', reason: 'Obsolète' },
    actor: { kind: 'human', userId: 'brice' },
    tokenHash: null,
    at: new Date(MISSION_NOW.getTime() + 60_000),
  })
  expect(applied.kind).toBe('applied')
}

async function rowsOf(workspaceId: string) {
  const { db } = database
  return {
    workspaces: await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)),
    entries: await db
      .select()
      .from(workspaceEntries)
      .where(eq(workspaceEntries.workspaceId, workspaceId)),
    claims: await db
      .select()
      .from(workspaceClaims)
      .where(eq(workspaceClaims.workspaceId, workspaceId)),
    participants: await db
      .select()
      .from(workspaceParticipants)
      .where(eq(workspaceParticipants.workspaceId, workspaceId)),
    members: await db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId)),
    linked: await db
      .select()
      .from(workspaceLinkedContexts)
      .where(eq(workspaceLinkedContexts.workspaceId, workspaceId)),
  }
}

describe('DrizzleWorkspaceStore : delete', () => {
  it('refuse un workspace ouvert, sans rien supprimer', async () => {
    expect(await store.delete(OPEN)).toEqual({
      kind: 'refused',
      verdict: { ok: false, reason: 'workspace-open' },
    })
    const rows = await rowsOf(OPEN)
    expect(rows.workspaces).toHaveLength(1)
    expect(rows.entries.length).toBeGreaterThan(0)
  })

  it('identifiant inconnu : not-found', async () => {
    expect(await store.delete('ws-inconnu')).toEqual({ kind: 'not-found' })
  })

  it('refuse un workspace fermé qui porte une mission vivante, avec le décompte', async () => {
    await attach('vivante', CLOSED)
    await attach('close', CLOSED)
    await drop('close')
    expect(await store.delete(CLOSED)).toEqual({
      kind: 'refused',
      verdict: { ok: false, reason: 'workspace-has-live-missions', live: 1 },
    })
    expect((await rowsOf(CLOSED)).workspaces).toHaveLength(1)
  })

  it('supprime le workspace fermé et tout ce qui le référence', async () => {
    const [context] = await database.db.select({ id: contexts.id }).from(contexts).limit(1)
    expect(context).toBeDefined()
    if (context === undefined) return
    await database.db
      .insert(workspaceLinkedContexts)
      .values({ workspaceId: CLOSED, position: 0, contextId: context.id })
    await database.db.insert(workspaceClaims).values({
      id: 'claim-orphelin',
      workspaceId: CLOSED,
      repo: 'allovoisins/api',
      area: 'src/**',
      holderUserId: 'brice',
      holderSessionLabel: 'node-1',
      holderRepo: null,
      acquiredAt: MISSION_NOW.toISOString(),
      expiresAt: MISSION_NOW.toISOString(),
      ttlMinutes: 30,
    })
    const before = await rowsOf(CLOSED)
    expect(before.entries.length).toBeGreaterThan(0)
    expect(before.participants.length).toBeGreaterThan(0)
    expect(before.members.length).toBeGreaterThan(0)

    expect(await store.delete(CLOSED)).toEqual({ kind: 'deleted' })

    expect(await rowsOf(CLOSED)).toEqual({
      workspaces: [],
      entries: [],
      claims: [],
      participants: [],
      members: [],
      linked: [],
    })
    expect(await store.findBySlug('upgrade-node-24')).toBeNull()
    // Les autres workspaces restent intacts.
    expect((await rowsOf(OPEN)).entries.length).toBeGreaterThan(0)
  })

  it('détache les missions closes rattachées, qui restent', async () => {
    await attach('close-a', CLOSED)
    await attach('close-b', CLOSED)
    await drop('close-a')
    await drop('close-b')
    expect(await store.delete(CLOSED)).toEqual({ kind: 'deleted' })
    const rows = await database.db.select().from(missions)
    expect(rows.map((row) => [row.slug, row.workspaceId]).sort()).toEqual([
      ['close-a', null],
      ['close-b', null],
    ])
  })

  it('refuse un workspace fermé dont les missions rattachées sont vivantes à l’instant du verrou', async () => {
    await attach('vivante', CLOSED)
    await attach('close', CLOSED)
    await drop('close')
    expect(await store.delete(CLOSED)).toMatchObject({ kind: 'refused' })
    const rows = await database.db.select().from(missions)
    expect(rows.map((row) => [row.slug, row.workspaceId]).sort()).toEqual([
      ['close', CLOSED],
      ['vivante', CLOSED],
    ])
  })
})
