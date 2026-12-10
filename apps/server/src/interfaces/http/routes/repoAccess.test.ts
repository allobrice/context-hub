/**
 * Filtrage par accès repo GitHub (PR 9) : de bout en bout par l'API REST et le MCP, avec une org
 * configurée et des accès enregistrés comme les écrirait le login GitHub.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ContextDraftInput } from '@context-hub/domain/context/editing.ts'
import { ApiErrorSchema } from '@context-hub/domain/schemas/errors.ts'
import { MissionDetailSchema, MissionListSchema } from '@context-hub/domain/schemas/missions.ts'

import { toUserId } from '../../../application/viewer.ts'
import { ManualClock } from '../../../test/manualClock.ts'
import { MISSION_NOW, PROMPT } from '../../../test/missionFixtures.ts'
import { CAMILLE_TOKEN, createTestApp, type TestApp } from '../../../test/testApp.ts'

type MissionInput = Parameters<TestApp['missions']['createByHuman']>[1]

const SITE = 'AlloVoisins/ILokYou-Site'
const FRONT = 'AlloVoisins/Front'
/** Repo hors org : invérifiable, visible de son créateur seul. */
const PERSONAL_REPO = 'allobrice/context-hub'
const HOUR = 60 * 60 * 1000

let api: TestApp
let clock: ManualClock

beforeEach(async () => {
  clock = new ManualClock(MISSION_NOW)
  api = await createTestApp({
    clock,
    demoMissions: false,
    uiAuth: {
      identity: null,
      cipher: null,
      githubLinks: new Map(),
      devLogin: false,
      repoOrg: 'AlloVoisins',
    },
  })
  // Brice a accès aux deux repos de l'org (casse différente de GitHub), Camille au site seulement.
  await api.database.users.recordRepoAccess(
    toUserId('brice'),
    { owners: ['AlloVoisins'], repos: ['allovoisins/ilokyou-site', FRONT] },
    clock.now(),
  )
  await api.database.users.recordRepoAccess(
    toUserId('camille'),
    { owners: ['AlloVoisins'], repos: [SITE] },
    clock.now(),
  )
})

afterEach(() => api.close())

function missionInput(repo: string, title: string): MissionInput {
  return {
    title,
    summary: 'Une ligne de résumé.',
    prompt: PROMPT,
    priority: 'P2',
    tags: ['perf'],
    scope: { kind: 'team', team: 'allovoisins' },
    origin: { label: 'Audit', batchId: null },
    codeRef: { repo, commit: 'abc1234', files: ['README.md'] },
    linkedContextIds: [],
  }
}

async function createMission(repo: string, title: string, token?: string): Promise<Response> {
  return api.request('/api/missions', {
    method: 'POST',
    body: missionInput(repo, title),
    ...(token === undefined ? {} : { token }),
  })
}

async function slugOf(response: Response): Promise<string> {
  expect(response.status).toBe(201)
  return MissionDetailSchema.parse(await response.json()).mission.slug
}

async function visibleSlugs(token?: string): Promise<string[]> {
  const response = await api.request('/api/missions?filter=all', {
    ...(token === undefined ? {} : { token }),
  })
  return MissionListSchema.parse(await response.json())
    .items.map((item) => item.slug)
    .sort()
}

function projectDraft(repo: string, slug: string): ContextDraftInput {
  return {
    title: `Contexte ${slug}`,
    slug,
    description: 'Contexte de projet',
    collectionId: null,
    tags: ['testing'],
    scope: { kind: 'project', repo },
    content: '# Contexte\n\nUn contenu propre.',
    versionNote: 'Version initiale',
  }
}

describe('missions filtrées par accès repo', () => {
  it('chacun ne voit que les missions des repos que GitHub lui ouvre ; hors org : le créateur seul', async () => {
    const site = await slugOf(await createMission(SITE, 'Mission du site'))
    const front = await slugOf(await createMission(FRONT, 'Mission du front'))
    const personal = await slugOf(await createMission(PERSONAL_REPO, 'Mission perso'))

    expect(await visibleSlugs()).toEqual([front, personal, site].sort())
    expect(await visibleSlugs(CAMILLE_TOKEN)).toEqual([site])
    for (const hidden of [front, personal]) {
      const response = await api.request(`/api/missions/${hidden}`, { token: CAMILLE_TOKEN })
      expect(response.status).toBe(404)
    }
  })

  it('refuse de créer une mission sur un repo de l’org inaccessible (repo-forbidden)', async () => {
    const refused = await createMission(FRONT, 'Mission refusée', CAMILLE_TOKEN)
    expect(refused.status).toBe(422)
    expect(ApiErrorSchema.parse(await refused.json())).toMatchObject({
      code: 'MISSION_RULE',
      details: { violations: ['repo-forbidden'] },
    })
    // Un repo hors org reste permis : Camille en sera la seule lectrice.
    const own = await slugOf(await createMission('camille/outils', 'Ses outils', CAMILLE_TOKEN))
    expect(await visibleSlugs(CAMILLE_TOKEN)).toEqual([own])
    expect(await visibleSlugs()).not.toContain(own)
  })

  it('fail closed : un accès non relu depuis 24 h ne donne plus que les repos hors org créés', async () => {
    const site = await slugOf(await createMission(SITE, 'Mission du site'))
    const personal = await slugOf(await createMission(PERSONAL_REPO, 'Mission perso'))
    clock.advance(24 * HOUR)
    expect(await visibleSlugs()).toEqual([personal])
    expect(await visibleSlugs(CAMILLE_TOKEN)).toEqual([])
    await api.database.users.recordRepoAccess(
      toUserId('camille'),
      { owners: ['AlloVoisins'], repos: [SITE] },
      clock.now(),
    )
    expect(await visibleSlugs(CAMILLE_TOKEN)).toEqual([site])
  })

  it('le MCP applique le même filtre (mission_list, mission_take)', async () => {
    const front = await slugOf(await createMission(FRONT, 'Mission du front'))
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: api.fetch,
      requestInit: { headers: { Authorization: `Bearer ${CAMILLE_TOKEN}` } },
    })
    const client = new Client({ name: 'repo-access-tests', version: '1.0.0' })
    await client.connect(transport)
    try {
      const list = await client.callTool({ name: 'mission_list', arguments: {} })
      expect(JSON.stringify(list)).not.toContain(front)
      const take = await client.callTool({
        name: 'mission_take',
        arguments: { slug: front, session: 'web-1', repo: FRONT },
      })
      expect(take.isError).toBe(true)
    } finally {
      await client.close()
    }
  })
})

describe('contextes de projet filtrés par accès repo', () => {
  it('masque un contexte de projet d’un repo inaccessible et refuse d’en créer', async () => {
    const created = await api.request('/api/contexts', {
      method: 'POST',
      body: projectDraft(FRONT, 'front/conventions'),
    })
    expect(created.status).toBe(201)

    const hidden = await api.request('/api/contexts/front%2Fconventions', { token: CAMILLE_TOKEN })
    expect(hidden.status).toBe(404)
    const list = await api.request('/api/contexts?query=Contexte', { token: CAMILLE_TOKEN })
    expect(JSON.stringify(await list.json())).not.toContain('front/conventions')

    const refused = await api.request('/api/contexts', {
      method: 'POST',
      body: projectDraft(FRONT, 'front/autre'),
      token: CAMILLE_TOKEN,
    })
    expect(refused.status).toBe(422)
    expect(ApiErrorSchema.parse(await refused.json())).toMatchObject({
      code: 'DRAFT_REJECTED',
      details: { reasons: ['repo-forbidden'] },
    })
  })
})
