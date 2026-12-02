/**
 * Prérequis côté cas d'usage : la création relit les missions citées et applique
 * `reviewDependencies` (422 `MISSION_RULE`), le détail et la prise servent les vrais prérequis, `next`
 * transmet le lot et le filtre d'approbation au store, le balayage garde ses compteurs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MissionRuleError, MissionTransitionError } from '@context-hub/domain/missions/errors.ts'

import { ManualClock } from '../../test/manualClock.ts'
import { MISSION_NOW, PROMPT } from '../../test/missionFixtures.ts'
import { createTestApp, type TestApp } from '../../test/testApp.ts'
import { BRICE } from '../../test/testDatabase.ts'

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
