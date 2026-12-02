import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AUTH_BATCH_ID, MISSION_FIXTURES } from '@context-hub/domain/fixtures/missions.ts'
import { MIGRATION_AUTH_ID } from '@context-hub/domain/fixtures/workspaces.ts'

import { BRICE, createTestDatabase, type TestDatabase } from '../../../test/testDatabase.ts'

let database: TestDatabase

beforeEach(async () => {
  database = await createTestDatabase()
})

afterEach(() => database.close())

describe('seedMissions', () => {
  it('insère chaque mission des fixtures', async () => {
    for (const { mission } of MISSION_FIXTURES) {
      expect(await database.missions.findBySlug(BRICE, mission.slug), mission.slug).not.toBeNull()
    }
  })

  it('insère les prérequis du lot à dépendances, rattaché au workspace migration-auth', async () => {
    const ios = await database.missions.findBySlug(BRICE, 'auth-session-ios')
    expect(ios).toMatchObject({
      workspaceId: MIGRATION_AUTH_ID,
      origin: { batchId: AUTH_BATCH_ID },
    })
    if (ios === null) return
    const prerequisites = await database.missions.prerequisites(ios.id)
    expect(prerequisites.map(({ slug, status }) => [slug, status])).toEqual([
      ['auth-contrat-session', 'done'],
      ['auth-endpoint-session', 'in_progress'],
    ])
  })
})
