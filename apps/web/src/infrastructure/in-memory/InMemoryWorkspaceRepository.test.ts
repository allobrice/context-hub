import { describe, expect, it } from 'vitest'

import { DEMO_USERS } from '@context-hub/domain/fixtures/workspaces.ts'
import { WorkspaceForbiddenError } from '@context-hub/domain/shared/errors.ts'

import { demoClock } from '../fixtures/clock.ts'
import { InMemoryOverviewRepository } from './InMemoryOverviewRepository.ts'
import { createDemoState } from './InMemoryStore.ts'
import { InMemoryWorkspaceRepository } from './InMemoryWorkspaceRepository.ts'
import { DEFAULT_SIMULATION } from './simulation.ts'

const simulation = { ...DEFAULT_SIMULATION, latencyMs: 0 }

/** Démo où Brice n'est plus membre de `slug` (seule Camille l'est). */
function withoutBriceIn(slug: string) {
  const state = createDemoState()
  for (const record of state.workspaces) {
    if (record.workspace.slug !== slug) continue
    record.members = record.members.map((member) => ({
      ...member,
      userId: DEMO_USERS.camille.id,
    }))
  }
  return {
    workspaces: new InMemoryWorkspaceRepository(state, simulation, demoClock),
    overview: new InMemoryOverviewRepository(state, simulation),
  }
}

describe('InMemoryWorkspaceRepository : appartenance, comme le serveur', () => {
  it('list : un workspace dont le lecteur n’est pas membre n’est pas listé, ni compté', async () => {
    const { workspaces } = withoutBriceIn('migration-auth')
    const { items, counts } = await workspaces.list('all')
    expect(items.map((item) => item.workspace.slug)).not.toContain('migration-auth')
    expect(counts.all).toBe(items.length)
    expect(items).toHaveLength(3)
  })

  it('get : le même workspace est refusé (WorkspaceForbiddenError), pas introuvable', async () => {
    await expect(
      withoutBriceIn('migration-auth').workspaces.get('migration-auth'),
    ).rejects.toBeInstanceOf(WorkspaceForbiddenError)
  })

  it('overview : le compteur de workspaces ouverts de la sidebar ne compte que ceux du lecteur', async () => {
    const { workspaces, overview } = withoutBriceIn('migration-auth')
    const { openWorkspaceCount } = await overview.getOverview()
    expect(openWorkspaceCount).toBe((await workspaces.list('open')).counts.open)
    expect(openWorkspaceCount).toBe(2)
  })
})
