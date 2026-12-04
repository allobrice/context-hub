import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CONTEXT_FIXTURES } from '@context-hub/domain/fixtures/contexts.ts'
import { WorkspaceOverviewSchema } from '@context-hub/domain/schemas/workspace.ts'

import { CAMILLE_TOKEN, createTestApp, type TestApp } from '../../../test/testApp.ts'

let api: TestApp

beforeEach(async () => {
  api = await createTestApp()
})

afterEach(() => api.close())

describe('GET /api/workspace', () => {
  it('renvoie la navigation de l’utilisateur authentifié (portées des fixtures)', async () => {
    const overview = WorkspaceOverviewSchema.parse(
      await (await api.request('/api/workspace')).json(),
    )
    expect(overview).toMatchObject({
      workspaceName: 'Espace AlloVoisins',
      currentUser: { name: 'Brice' },
      // 42 contextes, dont 3 archivés (non comptés, total comme portées).
      contextCount: 39,
      scopeCounts: { personal: 5, project: 11, team: 23 },
      mcpServer: { status: 'online', transport: 'HTTP' },
      openWorkspaceCount: 3,
      missionTodoCount: 7,
    })
    expect(overview.tagNames).toHaveLength(34)
  })

  it('ne compte pas les contextes personnels des autres', async () => {
    const response = await api.request('/api/workspace', { token: CAMILLE_TOKEN })
    const overview = WorkspaceOverviewSchema.parse(await response.json())
    const visible = CONTEXT_FIXTURES.map((record) => record.context).filter(
      (context) => context.scope.kind !== 'personal' && context.status !== 'archived',
    )
    expect(overview).toMatchObject({
      currentUser: { name: 'Camille' },
      contextCount: visible.length,
    })
    expect(overview.scopeCounts.personal).toBe(0)
  })

  it('exige un jeton (401)', async () => {
    expect((await api.request('/api/workspace', { token: null })).status).toBe(401)
  })
})
