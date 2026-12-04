/**
 * Prérequis côté cas d'usage : la création relit les missions citées et applique
 * `reviewDependencies` (422 `MISSION_RULE`), le détail et la prise servent les vrais prérequis, `next`
 * transmet le lot et le filtre d'approbation au store, le balayage garde ses compteurs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  MissionPrerequisitesUnstableError,
  MissionRuleError,
  MissionTransitionError,
} from '@context-hub/domain/missions/errors.ts'

import { ManualClock } from '../../test/manualClock.ts'
import { MISSION_NOW, PROMPT } from '../../test/missionFixtures.ts'
import { captureLogger, createTestApp, type TestApp } from '../../test/testApp.ts'
import { BRICE } from '../../test/testDatabase.ts'
import type { MissionStore } from '../ports/MissionStore.ts'
import { MissionService } from './MissionService.ts'

type MissionInput = Parameters<TestApp['missions']['createByHuman']>[1]

const FRONT = 'allovoisins/front'
const BATCH = 'batch-ios'
const RESULT = { summary: 'Contrat publié.', deliverables: [], metrics: [], acceptanceMet: true }
const DAY_MS = 24 * 60 * 60 * 1000

let api: TestApp
let clock: ManualClock

beforeEach(async () => {
  clock = new ManualClock(MISSION_NOW)
  api = await createTestApp({ clock, demoMissions: false })
})

afterEach(() => api.close())

function input(title: string, overrides: Partial<MissionInput> = {}): MissionInput {
  return {
    title,
    summary: 'Une ligne de résumé.',
    prompt: PROMPT,
    priority: 'P2',
    tags: ['perf'],
    scope: { kind: 'team', team: 'allovoisins' },
    origin: { label: 'Orchestration iOS', batchId: BATCH },
    codeRef: { repo: FRONT, commit: 'abc1234', files: [] },
    linkedContextIds: [],
    ...overrides,
  }
}

async function create(title: string, overrides: Partial<MissionInput> = {}): Promise<string> {
  return (await api.missions.createByHuman(BRICE, input(title, overrides))).mission.slug
}

async function violationsOf(promise: Promise<unknown>): Promise<readonly string[]> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  if (!(error instanceof MissionRuleError)) throw new Error('MissionRuleError attendue')
  return error.violations
}

async function takeAndComplete(slug: string): Promise<void> {
  const taken = await api.missions.take(BRICE, { slug }, { session: 'api-1', repo: FRONT })
  if (taken === null) throw new Error('prise attendue')
  await api.missions.complete(
    BRICE,
    slug,
    { session: 'api-1', repo: FRONT, token: taken.token },
    RESULT,
  )
}

describe('MissionService : création avec prérequis', () => {
  it('écrit les prérequis du lot ; le détail les sert, la mission est en attente', async () => {
    const contract = await create('Contrat API')
    const detail = await api.missions.createByHuman(
      BRICE,
      input('Écran iOS', { dependsOn: [contract] }),
    )
    expect(detail.mission).toMatchObject({
      status: 'ready',
      waiting: true,
      dependsOn: [{ slug: contract, title: 'Contrat API', status: 'ready' }],
    })
    expect((await api.missions.get(BRICE, detail.mission.slug)).mission.waiting).toBe(true)
  })

  it('refuse un prérequis inconnu, hors du lot ou fermé (422 MISSION_RULE), sans rien créer', async () => {
    const otherBatch = await create('Autre lot', {
      origin: { label: 'Autre', batchId: 'batch-autre' },
    })
    const dropped = await create('Abandonnée')
    await api.missions.drop(BRICE, dropped, 'Obsolète')

    expect(
      await violationsOf(
        api.missions.createByHuman(BRICE, input('Écran iOS', { dependsOn: ['inconnue'] })),
      ),
    ).toEqual(['unknown-dependency'])
    expect(
      await violationsOf(
        api.missions.createByHuman(BRICE, input('Écran iOS', { dependsOn: [otherBatch] })),
      ),
    ).toEqual(['dependency-outside-batch'])
    expect(
      await violationsOf(
        api.missions.createByHuman(BRICE, input('Écran iOS', { dependsOn: [dropped] })),
      ),
    ).toEqual(['dependency-closed'])
    expect(
      await violationsOf(
        api.missions.createByHuman(
          BRICE,
          input('Écran iOS', { scope: { kind: 'personal' }, dependsOn: [dropped] }),
        ),
      ),
    ).toEqual(['dependency-outside-scope'])
    const list = await api.missions.list(BRICE, {
      filter: 'all',
      tags: [],
      repo: null,
      batchId: null,
    })
    expect(list.items.map((mission) => mission.title).sort()).toEqual(['Abandonnée', 'Autre lot'])
  })

  it('une fois le prérequis terminé, la dépendante n’attend plus et se prend', async () => {
    const contract = await create('Contrat API')
    const ios = await create('Écran iOS', { dependsOn: [contract] })
    await takeAndComplete(contract)
    const taken = await api.missions.take(BRICE, { slug: ios }, { session: 'ios-1', repo: FRONT })
    expect(taken?.mission).toMatchObject({
      status: 'in_progress',
      waiting: false,
      dependsOn: [{ slug: contract, status: 'done' }],
    })
  })
})

describe('MissionService : rattachement à un workspace', () => {
  it('portée personnelle : personal-in-workspace, vérifié avant de résoudre le workspace', async () => {
    // Workspace inconnu : la règle de portée tombe d'abord (pas de WorkspaceNotFoundError).
    expect(
      await violationsOf(
        api.missions.createByHuman(
          BRICE,
          input('Écran iOS', { scope: { kind: 'personal' }, workspace: 'inconnu' }),
        ),
      ),
    ).toEqual(['personal-in-workspace'])
  })
})

/**
 * Prérequis changés entre la revue et l'écriture : `before` agit juste avant le premier
 * `store.create` (le store relit alors sous verrou et répond `prerequisites-changed`) ; `always` :
 * avant chaque `store.create`.
 */
function serviceWithRace(before: () => Promise<void>, always = false): MissionService {
  const store = api.database.missions
  let raced = false
  const racing: MissionStore = new Proxy(store, {
    get(target, property, receiver): unknown {
      if (property !== 'create') return Reflect.get(target, property, receiver)
      const create: MissionStore['create'] = async (mission, event, prerequisites) => {
        if (always || !raced) {
          raced = true
          await before()
        }
        return target.create(mission, event, prerequisites)
      }
      return create
    },
  })
  return new MissionService({
    store: racing,
    contextStore: api.database.contexts,
    clock,
    journal: {
      resolve: (viewer, slug) => api.workspaces.resolveForMission(viewer, slug),
      isMember: (workspaceId, userId) => api.workspaces.isMissionJournalMember(workspaceId, userId),
      record: (workspaceId, line) => api.workspaces.recordMission(workspaceId, line),
    },
    logger: captureLogger().logger,
    newId: () => 'mission-course',
  })
}

describe('MissionService : prérequis changés pendant la création', () => {
  it('prérequis pris entre-temps : revu à nouveau, puis créée (relance réussie)', async () => {
    const contract = await create('Contrat API')
    const service = serviceWithRace(async () => {
      await api.missions.take(BRICE, { slug: contract }, { session: 'api-1', repo: FRONT })
    })
    const detail = await service.createByHuman(BRICE, input('Écran iOS', { dependsOn: [contract] }))
    expect(detail.mission).toMatchObject({
      waiting: true,
      dependsOn: [{ slug: contract, status: 'in_progress' }],
    })
  })

  it('prérequis abandonné entre-temps : MissionRuleError dependency-closed, rien de créé', async () => {
    const contract = await create('Contrat API')
    const service = serviceWithRace(async () => {
      await api.missions.drop(BRICE, contract, 'Obsolète')
    })
    expect(
      await violationsOf(
        service.createByHuman(BRICE, input('Écran iOS', { dependsOn: [contract] })),
      ),
    ).toEqual(['dependency-closed'])
    expect(await api.missions.get(BRICE, contract)).toMatchObject({
      mission: { status: 'dropped' },
    })
    const list = await api.missions.list(BRICE, {
      filter: 'all',
      tags: [],
      repo: null,
      batchId: null,
    })
    expect(list.items.map((mission) => mission.title)).toEqual(['Contrat API'])
  })
})

describe('MissionService : prérequis instables', () => {
  it('changés à chaque relecture : MissionPrerequisitesUnstableError (à rejouer), rien de créé', async () => {
    const contract = await create('Contrat API')
    const session = { session: 'api-1', repo: FRONT }
    let held = false
    // Le prérequis est pris puis libéré en boucle : chaque relecture le trouve changé.
    const service = serviceWithRace(async () => {
      if (held) await api.missions.release(BRICE, contract)
      else await api.missions.take(BRICE, { slug: contract }, session)
      held = !held
    }, true)
    const error: unknown = await service
      .createByHuman(BRICE, input('Écran iOS', { dependsOn: [contract] }))
      .then(
        () => null,
        (reason: unknown) => reason,
      )
    expect(error).toBeInstanceOf(MissionPrerequisitesUnstableError)
    expect(error).toMatchObject({ code: 'MISSION_PREREQUISITES_UNSTABLE', rereads: 5 })
    const list = await api.missions.list(BRICE, {
      filter: 'all',
      tags: [],
      repo: null,
      batchId: null,
    })
    expect(list.items.map((mission) => mission.title)).toEqual(['Contrat API'])
  })
})

describe('MissionService : rejet d’un prérequis', () => {
  it('refusé tant qu’une mission en dépend (MissionTransitionError has-dependents)', async () => {
    const session = { session: 'ios-1', repo: FRONT }
    const contract = (await api.missions.createBySession(BRICE, input('Contrat API'), session))
      .mission.slug
    await api.missions.createBySession(
      BRICE,
      input('Écran iOS', { dependsOn: [contract] }),
      session,
    )
    const refused: unknown = await api.missions.reject(BRICE, contract, null).then(
      () => null,
      (reason: unknown) => reason,
    )
    expect(refused).toBeInstanceOf(MissionTransitionError)
    expect(refused).toMatchObject({ refusal: { rejection: 'has-dependents', command: 'reject' } })
    expect((await api.missions.get(BRICE, contract)).mission.status).toBe('draft')
  })
})

describe('MissionService : next', () => {
  it('transmet le lot et le filtre d’approbation humaine au store', async () => {
    await create('Autre lot', { priority: 'P1', origin: { label: 'Autre', batchId: 'batch-x' } })
    const mine = await create('Du lot', { priority: 'P3' })
    const session = { session: 'ios-1', repo: FRONT }
    const taken = await api.missions.take(
      BRICE,
      { next: { tags: [], repo: null, batchId: BATCH, approvedOnly: true } },
      session,
    )
    expect(taken?.mission.slug).toBe(mine)
    // Créée par une session en portée personnelle : prête, mais sans accord humain.
    await api.missions.createBySession(
      BRICE,
      input('Sans accord', { scope: { kind: 'personal' } }),
      session,
    )
    expect(
      await api.missions.take(
        BRICE,
        { next: { tags: [], repo: null, batchId: BATCH, approvedOnly: true } },
        session,
      ),
    ).toBeNull()
  })
})

describe('MissionService : balayage', () => {
  it('expireDue garde ses compteurs (expirées, libérées)', async () => {
    await create('Oubliée')
    clock.advance(15 * DAY_MS)
    expect(await api.missions.expireDue()).toEqual({ expired: 1, released: 0 })
  })
})

describe('file : facettes', () => {
  function serviceCountingFacets(): { service: MissionService; calls: () => number } {
    const store = api.database.missions
    let count = 0
    const counting: MissionStore = new Proxy(store, {
      get(target, property, receiver): unknown {
        if (property !== 'facets') return Reflect.get(target, property, receiver)
        const facets: MissionStore['facets'] = (viewer, batchId, statuses) => {
          count += 1
          return target.facets(viewer, batchId, statuses)
        }
        return facets
      },
    })
    const service = new MissionService({
      store: counting,
      contextStore: api.database.contexts,
      clock,
      journal: {
        resolve: (viewer, slug) => api.workspaces.resolveForMission(viewer, slug),
        isMember: (workspaceId, userId) =>
          api.workspaces.isMissionJournalMember(workspaceId, userId),
        record: (workspaceId, line) => api.workspaces.recordMission(workspaceId, line),
      },
      logger: captureLogger().logger,
      newId: () => 'mission-facettes',
    })
    return { service, calls: () => count }
  }

  it('queue (MCP mission_list) ne calcule pas les facettes ; list (UI) si', async () => {
    await create('Contrat API')
    const { service, calls } = serviceCountingFacets()
    const query = { filter: 'all', tags: [], repo: null, batchId: null } as const
    const queue = await service.queue(BRICE, query)
    expect(queue.items).toHaveLength(1)
    expect('facets' in queue).toBe(false)
    expect(calls()).toBe(0)
    const list = await service.list(BRICE, query)
    expect(list.facets.batches).toEqual([{ batchId: BATCH, label: 'Orchestration iOS' }])
    expect(calls()).toBe(1)
  })
})
