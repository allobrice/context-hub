import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CONTEXT_FIXTURES } from '@mnemo/domain/fixtures/contexts.ts'
import { WorkspaceOverviewSchema } from '@mnemo/domain/schemas/workspace.ts'

import { toUserId } from '../../../application/viewer.ts'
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
      currentUser: { name: 'Brice', avatarUrl: null },
      // 42 contextes, dont 3 archivés (non comptés, total comme portées).
      contextCount: 39,
      scopeCounts: { personal: 5, project: 11, team: 23 },
      mcpServer: { status: 'online', transport: 'HTTP' },
      openWorkspaceCount: 4,
      missionTodoCount: 17,
      // 11 missions à valider (dont le lot « Perf déconnecté »), les questions #25 d'avis-clients et
      // #46 de migration-auth, 8 brouillons de Brice (7 jamais publiés et la v5).
      inbox: { toValidate: 11, openQuestions: 2, myDrafts: 8 },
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

  it('donne l’avatar GitHub d’un compte déjà connecté par GitHub, par son identifiant numérique', async () => {
    await api.database.users.recordGitHubLogin(
      toUserId('brice'),
      {
        identity: { id: 583231, login: 'brice-gh', name: 'Brice' },
        refreshTokenEnc: null,
        at: api.database.clock.now(),
      },
      true,
    )
    const overview = WorkspaceOverviewSchema.parse(
      await (await api.request('/api/workspace')).json(),
    )
    expect(overview.currentUser.avatarUrl).toBe(
      'https://avatars.githubusercontent.com/u/583231?s=64&v=4',
    )
  })

  it('exige un jeton (401)', async () => {
    expect((await api.request('/api/workspace', { token: null })).status).toBe(401)
  })
})
