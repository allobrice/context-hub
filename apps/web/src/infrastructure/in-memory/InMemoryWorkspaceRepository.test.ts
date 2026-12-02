import { describe, expect, it } from 'vitest'

import { DEMO_USERS } from '@context-hub/domain/fixtures/workspaces.ts'
import { WorkspaceForbiddenError } from '@context-hub/domain/shared/errors.ts'

import { demoClock } from '../fixtures/clock.ts'
import { createDemoState } from './InMemoryStore.ts'
import { InMemoryWorkspaceRepository } from './InMemoryWorkspaceRepository.ts'
import { DEFAULT_SIMULATION } from './simulation.ts'

/** Démo où Brice n'est plus membre de migration-auth (seule Camille l'est). */
function withoutBriceIn(slug: string) {
  const state = createDemoState()
  for (const record of state.workspaces) {
    if (record.workspace.slug !== slug) continue
    record.members = record.members.map((member) => ({
      ...member,
      userId: DEMO_USERS.camille.id,
    }))
  }
  const simulation = { ...DEFAULT_SIMULATION, latencyMs: 0 }
  return new InMemoryWorkspaceRepository(state, simulation, demoClock)
}

describe('InMemoryWorkspaceRepository : appartenance, comme le serveur', () => {
  it('list : un workspace dont le lecteur n’est pas membre n’est pas listé, ni compté', async () => {
    const repository = withoutBriceIn('migration-auth')
    const { items, counts } = await repository.list('all')
    expect(items.map((item) => item.workspace.slug)).not.toContain('migration-auth')
    expect(counts.all).toBe(items.length)
    expect(items).toHaveLength(3)
  })

  it('get : le même workspace est refusé (WorkspaceForbiddenError), pas introuvable', async () => {
    await expect(withoutBriceIn('migration-auth').get('migration-auth')).rejects.toBeInstanceOf(
      WorkspaceForbiddenError,
    )
  })
})
