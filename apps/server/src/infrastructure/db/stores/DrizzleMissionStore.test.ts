import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createMission } from '@mnemo/domain/missions/lifecycle.ts'
import {
  MISSION_BATCH_FACET_LIMIT,
  MISSION_FILTER_STATUSES,
  type MissionResult,
} from '@mnemo/domain/missions/types.ts'

import type { ApplyResult, TakeResult } from '../../../application/ports/MissionStore.ts'
import { MISSION_NOW, newMission, readyMission, sessionRef } from '../../../test/missionFixtures.ts'
import {
  BRICE,
  CAMILLE,
  createTestDatabase,
  type TestDatabase,
} from '../../../test/testDatabase.ts'
import { missionTags } from '../schema.ts'
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'

const MINUTE = 60 * 1000
const later = (minutes: number) => new Date(MINUTE_NOW + minutes * MINUTE)
const MINUTE_NOW = MISSION_NOW.getTime()
const WEB_1 = sessionRef('web-1')
const WEB_2 = sessionRef('web-2')
const RESULT: MissionResult = {
  summary: 'Image héro préchargée.',
  deliverables: [{ kind: 'pr', ref: 'allovoisins/front#42' }],
  metrics: [{ name: 'LCP', before: '4,1 s', after: '2,2 s' }],
  acceptanceMet: true,
}

let database: TestDatabase
let store: DrizzleMissionStore

beforeEach(async () => {
  database = await createTestDatabase({ demoMissions: false })
  store = new DrizzleMissionStore(database.db)
})

afterEach(() => database.close())

async function seed(
  slug: string,
  overrides: Parameters<typeof newMission>[1] = {},
  now = MISSION_NOW,
) {
  const { mission, event } = readyMission(slug, overrides, now)
  expect(await store.create(mission, event)).toEqual({ kind: 'created' })
  return mission
}

function takeSlug(
  slug: string,
  session = WEB_1,
  at = MISSION_NOW,
  tokenHash = `hash-${session.sessionLabel}`,
) {
  return store.take({ viewer: BRICE, target: { slug }, session, tokenHash, at })
}

function takeNext(tags: readonly string[] = [], repo: string | null = null, at = MISSION_NOW) {
  return store.take({
    viewer: BRICE,
    target: { next: { tags, repo } },
    session: WEB_1,
    tokenHash: 'hash-web-1',
    at,
  })
}

function takenSlug(result: TakeResult): string {
  if (result.kind !== 'taken') throw new Error(`prise attendue, obtenu ${result.kind}`)
  return result.mission.slug
}

function appliedStatus(result: ApplyResult): string {
  if (result.kind !== 'applied') throw new Error(`transition attendue, obtenu ${result.kind}`)
  return result.transition.kind === 'deleted' ? 'deleted' : result.transition.mission.status
}

describe('DrizzleMissionStore : création et lecture', () => {
  it('relit la mission telle qu’écrite (tags ordonnés, origine avec le nom de la session)', async () => {
    const mission = await seed('lcp-home', { tags: ['perf', 'home', 'lcp'] })
    expect(await store.findBySlug(BRICE, 'lcp-home')).toEqual(mission)
  })

  it('refuse un slug déjà pris', async () => {
    await seed('lcp-home')
    const { mission, event } = readyMission('lcp-home', { id: 'other-id' })
    expect(await store.create(mission, event)).toEqual({ kind: 'slug-taken' })
  })

  it('applique la portée : une mission personnelle n’est visible que de son propriétaire', async () => {
    await seed('perso', { scope: { kind: 'personal', owner: 'brice' } })
    expect(await store.findBySlug(BRICE, 'perso')).not.toBeNull()
    expect(await store.findBySlug(CAMILLE, 'perso')).toBeNull()
    const result = await store.take({
      viewer: CAMILLE,
      target: { slug: 'perso' },
      session: sessionRef('web-9', 'camille'),
      tokenHash: 'h',
      at: MISSION_NOW,
    })
    expect(result.kind).toBe('not-found')
  })

  it('journalise la création', async () => {
    const mission = await seed('lcp-home')
    const events = await store.events(mission.id)
    expect(events.map((event) => event.type)).toEqual(['created'])
    expect(events[0]?.actor).toEqual({ userId: 'brice' })
  })

  it('une mission créée par une session en portée équipe est à valider', async () => {
    const { mission, event } = createMission(
      newMission('draft-1'),
      { kind: 'session', session: WEB_1 },
      MISSION_NOW,
    )
    await store.create(mission, event)
    expect((await store.findBySlug(BRICE, 'draft-1'))?.status).toBe('draft')
  })
})

describe('DrizzleMissionStore : take', () => {
  it('prend une mission par slug : réservation de 30 min, événement attribué à la session', async () => {
    await seed('lcp-home')
    const result = await takeSlug('lcp-home')
    if (result.kind !== 'taken') throw new Error(result.kind)
    expect(result.mission.claim).toEqual({
      session: WEB_1,
      acquiredAt: MISSION_NOW.toISOString(),
      expiresAt: later(30).toISOString(),
    })
    expect(result.event).toMatchObject({ type: 'taken', actor: WEB_1 })
    expect(await store.findBySlug(BRICE, 'lcp-home')).toEqual(result.mission)
  })

  it('refuse une mission déjà prise', async () => {
    await seed('lcp-home')
    await takeSlug('lcp-home')
    const second = await takeSlug('lcp-home', WEB_2)
    expect(second).toMatchObject({ kind: 'refused', error: { rejection: 'invalid-status' } })
  })

  it('next : la plus prioritaire, puis la plus ancienne', async () => {
    await seed('p2-old', { priority: 'P2' }, later(-60))
    await seed('p1-new', { priority: 'P1' }, later(-10))
    await seed('p1-old', { priority: 'P1' }, later(-30))
    expect(takenSlug(await takeNext())).toBe('p1-old')
    expect(takenSlug(await takeNext())).toBe('p1-new')
    expect(takenSlug(await takeNext())).toBe('p2-old')
    expect((await takeNext()).kind).toBe('empty')
  })

  it('next : filtre sur TOUS les tags demandés et sur le repo', async () => {
    await seed('perf-only', { tags: ['perf'] })
    await seed('perf-home', { tags: ['perf', 'home'] })
    await seed('api-perf', {
      tags: ['perf', 'home'],
      codeRef: { repo: 'allovoisins/api', commit: 'def5678', files: [] },
    })
    expect(takenSlug(await takeNext(['perf', 'home'], 'allovoisins/front'))).toBe('perf-home')
    expect((await takeNext(['perf', 'home'], 'allovoisins/front')).kind).toBe('empty')
  })

  it('next : ignore les missions à valider et celles hors de portée', async () => {
    const { mission, event } = createMission(
      newMission('draft-1'),
      { kind: 'session', session: WEB_1 },
      MISSION_NOW,
    )
    await store.create(mission, event)
    await seed('camille-perso', { scope: { kind: 'personal', owner: 'camille' } })
    expect((await takeNext()).kind).toBe('empty')
  })

  it('libère d’abord une réservation échue, dans la même transaction (sans attendre le job)', async () => {
    await seed('lcp-home')
    await takeSlug('lcp-home', WEB_1)
    const result = await takeSlug('lcp-home', WEB_2, later(31))
    if (result.kind !== 'taken') throw new Error(result.kind)
    expect(result.mission.claim.session).toEqual(WEB_2)
    const mission = await store.findBySlug(BRICE, 'lcp-home')
    const events = await store.events(mission?.id ?? '')
    expect(events.map((event) => [event.type, event.detail])).toEqual([
      ['created', 'ready'],
      ['taken', null],
      ['released', 'réservation expirée'],
      ['taken', null],
    ])
  })

  it('ne prend pas une mission arrivée à échéance : elle est expirée au passage', async () => {
    await seed('vieille')
    expect((await takeNext([], null, later(14 * 24 * 60))).kind).toBe('empty')
    expect((await store.findBySlug(BRICE, 'vieille'))?.status).toBe('expired')
  })
})

describe('DrizzleMissionStore : apply et jeton de réservation', () => {
  beforeEach(async () => {
    await seed('lcp-home')
    await takeSlug('lcp-home', WEB_1, MISSION_NOW, 'hash-ok')
  })

  function complete(tokenHash: string | null, session = WEB_1) {
    return store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'complete', result: RESULT },
      actor: { kind: 'session', session },
      tokenHash,
      at: later(5),
    })
  }

  it('termine avec le bon jeton, et efface le jeton', async () => {
    expect(appliedStatus(await complete('hash-ok'))).toBe('done')
    const mission = await store.findBySlug(BRICE, 'lcp-home')
    expect(mission?.result).toEqual(RESULT)
    expect(mission?.claim).toBeNull()
  })

  it('refuse la session détentrice sans le bon jeton (même label sur une autre machine)', async () => {
    expect((await complete('hash-autre')).kind).toBe('token-mismatch')
    expect((await complete(null)).kind).toBe('token-mismatch')
    expect((await store.findBySlug(BRICE, 'lcp-home'))?.status).toBe('in_progress')
  })

  it('vérifie le jeton avant les règles métier (rien n’est révélé sans lui)', async () => {
    const result = await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'complete', result: { ...RESULT, summary: '  ' } },
      actor: { kind: 'session', session: WEB_1 },
      tokenHash: 'hash-autre',
      at: later(5),
    })
    expect(result.kind).toBe('token-mismatch')
  })

  it('le jeton survit au contrôle de fraîcheur : freshness puis complete avec le même jeton', async () => {
    const freshness = await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'freshness', changedFiles: [] },
      actor: { kind: 'session', session: WEB_1 },
      tokenHash: 'hash-ok',
      at: later(1),
    })
    expect(appliedStatus(freshness)).toBe('in_progress')
    expect(appliedStatus(await complete('hash-ok'))).toBe('done')
  })

  it('refuse une autre session : not-holder', async () => {
    expect(await complete('hash-ok', WEB_2)).toMatchObject({
      kind: 'refused',
      error: { rejection: 'not-holder' },
    })
  })

  it('un humain libère sans jeton ; le jeton est effacé', async () => {
    const result = await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'release' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(5),
    })
    expect(appliedStatus(result)).toBe('ready')
    const retaken = await takeSlug('lcp-home', WEB_2, later(6), 'hash-2')
    expect(retaken.kind).toBe('taken')
  })

  it('renouvelle la réservation du détenteur (sans événement), refuse un mauvais jeton', async () => {
    const renewed = await store.renew({
      viewer: BRICE,
      slug: 'lcp-home',
      session: WEB_1,
      tokenHash: 'hash-ok',
      at: later(20),
    })
    if (renewed.kind !== 'renewed') throw new Error(renewed.kind)
    expect(renewed.mission.claim.expiresAt).toBe(later(50).toISOString())
    expect((await store.findBySlug(BRICE, 'lcp-home'))?.claim?.expiresAt).toBe(
      later(50).toISOString(),
    )
    const events = await store.events(renewed.mission.id)
    expect(events.map((event) => event.type)).toEqual(['created', 'taken'])
    const wrong = await store.renew({
      viewer: BRICE,
      slug: 'lcp-home',
      session: WEB_1,
      tokenHash: 'nope',
      at: later(21),
    })
    expect(wrong.kind).toBe('token-mismatch')
  })

  it('rapporte la fraîcheur et la relit avec le nom de la session', async () => {
    const result = await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'freshness', changedFiles: ['app/pages/index.vue'] },
      actor: { kind: 'session', session: WEB_1 },
      tokenHash: 'hash-ok',
      at: later(1),
    })
    expect(appliedStatus(result)).toBe('in_progress')
    expect((await store.findBySlug(BRICE, 'lcp-home'))?.freshness).toEqual({
      checkedAt: later(1).toISOString(),
      changedFiles: ['app/pages/index.vue'],
      checkedBy: WEB_1,
    })
  })
})

describe('DrizzleMissionStore : rejet, réouverture, échéances', () => {
  it('un rejet supprime la mission et ses tags, l’événement reste lisible', async () => {
    const { mission, event } = createMission(
      newMission('draft-1'),
      { kind: 'session', session: WEB_1 },
      MISSION_NOW,
    )
    await store.create(mission, event)
    const result = await store.apply({
      viewer: BRICE,
      slug: 'draft-1',
      command: { type: 'reject', reason: 'Hors sujet' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(1),
    })
    expect(appliedStatus(result)).toBe('deleted')
    expect(await store.findBySlug(BRICE, 'draft-1')).toBeNull()
    const tags = await database.db
      .select()
      .from(missionTags)
      .where(eq(missionTags.missionId, mission.id))
    expect(tags).toEqual([])
    const events = await store.events(mission.id)
    expect(events.at(-1)).toMatchObject({
      type: 'rejected',
      missionSlug: 'draft-1',
      missionTitle: 'Mission draft-1',
      detail: 'Hors sujet',
    })
  })

  it('rouvre une mission terminée : prête, résultat effacé, historique conservé', async () => {
    await seed('lcp-home')
    await takeSlug('lcp-home', WEB_1, MISSION_NOW, 'hash-ok')
    await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'complete', result: RESULT },
      actor: { kind: 'session', session: WEB_1 },
      tokenHash: 'hash-ok',
      at: later(5),
    })
    const reopened = await store.apply({
      viewer: BRICE,
      slug: 'lcp-home',
      command: { type: 'reopen' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(10),
    })
    expect(appliedStatus(reopened)).toBe('ready')
    const mission = await store.findBySlug(BRICE, 'lcp-home')
    expect(mission?.result).toBeNull()
    expect((await store.events(mission?.id ?? '')).map((event) => event.type)).toEqual([
      'created',
      'taken',
      'completed',
      'reopened',
    ])
  })

  it('expireDue : libère les réservations échues et expire les missions non prises', async () => {
    await seed('prise')
    // Échéance à +10 min : après la prise (qui balaye l’échu), avant l’appel du job.
    await seed('oubliee', {}, later(-14 * 24 * 60 + 10))
    await takeSlug('prise', WEB_1, MISSION_NOW)
    const swept = await store.expireDue(later(31))
    expect(swept.applied.map(({ event }) => event.type).sort()).toEqual(['expired', 'released'])
    expect((await store.findBySlug(BRICE, 'prise'))?.status).toBe('ready')
    expect((await store.findBySlug(BRICE, 'oubliee'))?.status).toBe('expired')
    expect((await store.expireDue(later(32))).applied).toEqual([])
  })
})

describe('DrizzleMissionStore : list', () => {
  const QUERY = { tags: [], repo: null, batchId: null } as const

  async function dropAt(slug: string, minutes: number) {
    const result = await store.apply({
      viewer: BRICE,
      slug,
      command: { type: 'drop', reason: 'Obsolète' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(minutes),
    })
    expect(appliedStatus(result)).toBe('dropped')
  }

  it('ne lit pas le prompt : la requête de liste ne sélectionne pas la colonne', async () => {
    await seed('lcp-home')
    const capture = database.captureQueries()
    const { missions } = await store.list(BRICE, {
      ...QUERY,
      statuses: MISSION_FILTER_STATUSES.all,
      archiveLimit: null,
    })
    const listSql = capture.queries.filter(
      (source) => source.includes('from "missions"') && !source.includes('count('),
    )
    capture.stop()
    expect(listSql).not.toHaveLength(0)
    for (const source of listSql) {
      expect(source).not.toMatch(/"prompt"/)
      expect(source).not.toMatch(/"claim_token_hash"/)
    }
    expect(missions.map((mission) => mission.slug)).toEqual(['lcp-home'])
    expect(missions[0]).not.toHaveProperty('prompt')
    expect(missions[0]).toMatchObject({
      tags: ['perf'],
      origin: { session: { userName: 'Brice' } },
    })
  })

  it('borne les archivées aux N closes le plus récemment ; compteurs et missions ouvertes entiers', async () => {
    for (const index of [1, 2, 3, 4]) await seed(`archivee-${String(index)}`)
    await seed('ouverte')
    // Closes dans l'ordre 3, 1, 4, 2 : les deux plus récentes sont 4 puis 2.
    for (const [slug, minutes] of [
      ['archivee-3', 1],
      ['archivee-1', 2],
      ['archivee-4', 3],
      ['archivee-2', 4],
    ] as const) {
      await dropAt(slug, minutes)
    }

    const archived = await store.list(BRICE, {
      ...QUERY,
      statuses: MISSION_FILTER_STATUSES.archived,
      archiveLimit: 2,
    })
    expect(archived.missions.map((mission) => mission.slug).sort()).toEqual([
      'archivee-2',
      'archivee-4',
    ])
    expect(archived.statusCounts.dropped).toBe(4)

    const all = await store.list(BRICE, {
      ...QUERY,
      statuses: MISSION_FILTER_STATUSES.all,
      archiveLimit: 2,
    })
    expect(all.missions.map((mission) => mission.slug).sort()).toEqual([
      'archivee-2',
      'archivee-4',
      'ouverte',
    ])

    const unbounded = await store.list(BRICE, {
      ...QUERY,
      statuses: MISSION_FILTER_STATUSES.all,
      archiveLimit: null,
    })
    expect(unbounded.missions).toHaveLength(5)
  })
})

describe('DrizzleMissionStore : batchOrigin', () => {
  it('origine de la plus ancienne mission visible, compteurs du lot, en deux requêtes', async () => {
    await seed('recente')
    await seed(
      'ancienne',
      { origin: { ...newMission('x').origin, label: 'Audit perf · premier passage' } },
      later(-10),
    )
    await seed(
      'autre-lot',
      { origin: { ...newMission('x').origin, batchId: 'batch-autre' } },
      later(-20),
    )
    await seed('privee-camille', { scope: { kind: 'personal', owner: 'camille' } }, later(-30))
    await store.apply({
      viewer: BRICE,
      slug: 'recente',
      command: { type: 'drop', reason: 'Doublon' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(1),
    })

    const capture = database.captureQueries()
    const origin = await store.batchOrigin(BRICE, 'batch-perf')
    const queries = capture.queries.length
    capture.stop()

    expect(origin).toEqual({
      label: 'Audit perf · premier passage',
      session: sessionRef('audit-1'),
      repo: 'allovoisins/front',
      commit: 'abc1234',
      createdAt: later(-10).toISOString(),
      counts: { draft: 0, ready: 1, in_progress: 0, done: 0, dropped: 1, expired: 0 },
    })
    expect(queries).toBe(2)
  })

  it('lot inconnu, ou sans mission visible : null', async () => {
    await seed('privee-camille', {
      scope: { kind: 'personal', owner: 'camille' },
      origin: { ...newMission('x').origin, batchId: 'batch-camille' },
    })
    expect(await store.batchOrigin(BRICE, 'batch-camille')).toBeNull()
    expect(await store.batchOrigin(CAMILLE, 'batch-camille')).not.toBeNull()
    expect(await store.batchOrigin(BRICE, 'inconnu')).toBeNull()
  })
})

describe('DrizzleMissionStore : balayage et modification', () => {
  it('balaye N missions échues en chargeant tags et noms une seule fois', async () => {
    for (const index of [1, 2, 3, 4, 5]) {
      await seed(`oubliee-${String(index)}`, {}, later(-14 * 24 * 60 - index))
    }
    const capture = database.captureQueries()
    const swept = await store.expireDue(later(1))
    const loads = capture.queries.filter(
      (source) => source.startsWith('select') && /from "(mission_tags|users)"/.test(source),
    )
    capture.stop()
    expect(swept.applied.map(({ event }) => event.type)).toEqual(Array(5).fill('expired'))
    expect(loads).toHaveLength(2)
  })

  it('« Modifier » écrit un événement edited avec les champs changés', async () => {
    const mission = await seed('lcp-home')
    const result = await store.update({
      viewer: BRICE,
      slug: 'lcp-home',
      expectedUpdatedAt: mission.updatedAt,
      changes: {
        title: mission.title,
        summary: mission.summary,
        prompt: `${mission.prompt}\nPrécision.`,
        priority: 'P3',
        tags: mission.tags,
        batchId: mission.origin.batchId,
        suspicious: false,
      },
      at: later(5),
    })
    expect(result.kind).toBe('updated')
    const events = await store.events(mission.id)
    expect(events.at(-1)).toMatchObject({
      type: 'edited',
      actor: { userId: 'brice' },
      detail: 'prompt, priorité',
      at: later(5).toISOString(),
    })
  })
})

const ALL_STATUSES = MISSION_FILTER_STATUSES.all

describe('DrizzleMissionStore : facets', () => {
  it('tags et repos de toutes les missions visibles, tous statuts, triés ; filtre de lot seul', async () => {
    await seed('prete', { tags: ['perf', 'lcp'] })
    await seed('autre-repo', {
      tags: ['fonts'],
      codeRef: { repo: 'allovoisins/api', commit: 'abc1234', files: [] },
    })
    await seed('autre-lot', {
      tags: ['seo'],
      origin: { ...newMission('x').origin, batchId: 'batch-seo' },
    })
    await seed('privee-camille', {
      tags: ['secret-camille'],
      scope: { kind: 'personal', owner: 'camille' },
    })
    await store.apply({
      viewer: BRICE,
      slug: 'autre-repo',
      command: { type: 'drop', reason: 'Obsolète' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(1),
    })

    const batches = [
      { batchId: 'batch-perf', label: 'Audit perf · page d’accueil Nuxt' },
      { batchId: 'batch-seo', label: 'Audit perf · page d’accueil Nuxt' },
    ]
    expect(await store.facets(BRICE, null, ALL_STATUSES)).toEqual({
      tags: ['fonts', 'lcp', 'perf', 'seo'],
      repos: ['allovoisins/api', 'allovoisins/front'],
      batches,
    })
    expect(await store.facets(BRICE, 'batch-perf', ALL_STATUSES)).toEqual({
      tags: ['fonts', 'lcp', 'perf'],
      repos: ['allovoisins/api', 'allovoisins/front'],
      batches,
    })
    expect(await store.facets(BRICE, 'inconnu', ALL_STATUSES)).toEqual({
      tags: [],
      repos: [],
      batches,
    })
  })

  it('facettes limitées aux statuts de l’onglet : lot clos absent de « À traiter », lot mixte partout', async () => {
    const origin = newMission('x').origin
    const drop = (slug: string) =>
      store.apply({
        viewer: BRICE,
        slug,
        command: { type: 'drop', reason: 'Obsolète' },
        actor: { kind: 'human', userId: 'brice' },
        tokenHash: null,
        at: later(1),
      })
    await seed('clos-1', {
      tags: ['ancien'],
      codeRef: { repo: 'demo/clos', commit: 'abc1234', files: [] },
      origin: { ...origin, batchId: 'lot-clos', label: 'Lot clos' },
    })
    await seed('clos-2', { origin: { ...origin, batchId: 'lot-clos', label: 'Lot clos' } })
    await seed('mixte-clos', {
      tags: ['mixte-clos'],
      origin: { ...origin, batchId: 'lot-mixte', label: 'Lot mixte' },
    })
    await seed('mixte-vivante', {
      tags: ['mixte-vivante'],
      origin: { ...origin, batchId: 'lot-mixte', label: 'Lot mixte' },
    })
    await drop('clos-1')
    await drop('clos-2')
    await drop('mixte-clos')

    const todo = await store.facets(BRICE, null, MISSION_FILTER_STATUSES.todo)
    expect(todo.batches.map(({ batchId }) => batchId)).toEqual(['lot-mixte'])
    expect(todo.repos).not.toContain('demo/clos')
    expect(todo.tags).toEqual(['mixte-vivante'])

    const archived = await store.facets(BRICE, null, MISSION_FILTER_STATUSES.archived)
    expect(archived.batches.map(({ batchId }) => batchId).sort()).toEqual(['lot-clos', 'lot-mixte'])
    expect(archived.repos).toContain('demo/clos')
    expect(archived.tags).toEqual(['ancien', 'mixte-clos', 'perf'])

    const all = await store.facets(BRICE, null, ALL_STATUSES)
    expect(all.batches.map(({ batchId }) => batchId).sort()).toEqual(['lot-clos', 'lot-mixte'])
    expect(all.tags).toEqual(['ancien', 'mixte-clos', 'mixte-vivante', 'perf'])
  })

  it('libellé de lot stable d’un onglet à l’autre : celui de la première mission, même close', async () => {
    const origin = newMission('x').origin
    await seed(
      'premiere',
      { origin: { ...origin, batchId: 'lot-x', label: 'Premier libellé' } },
      later(-20),
    )
    await seed(
      'suivante',
      { origin: { ...origin, batchId: 'lot-x', label: 'Libellé suivant' } },
      later(-10),
    )
    await store.apply({
      viewer: BRICE,
      slug: 'premiere',
      command: { type: 'drop', reason: 'Obsolète' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(1),
    })
    const labels = async (statuses: typeof ALL_STATUSES) =>
      (await store.facets(BRICE, null, statuses)).batches
        .filter(({ batchId }) => batchId === 'lot-x')
        .map(({ label }) => label)
    expect(await labels(MISSION_FILTER_STATUSES.todo)).toEqual(['Premier libellé'])
    expect(await labels(MISSION_FILTER_STATUSES.archived)).toEqual(['Premier libellé'])
    expect(await labels(ALL_STATUSES)).toEqual(['Premier libellé'])
    expect((await store.batchOrigin(BRICE, 'lot-x'))?.label).toBe('Premier libellé')
  })

  it('aucun statut : aucune facette', async () => {
    await seed('prete', { tags: ['perf'] })
    expect(await store.facets(BRICE, null, [])).toEqual({ tags: [], repos: [], batches: [] })
  })

  it('lots visibles, création la plus récente en tête, libellé de la première mission', async () => {
    const origin = newMission('x').origin
    await seed('seo-1', { origin: { ...origin, batchId: 'batch-seo', label: 'SEO' } }, later(-30))
    await seed('perf-2', { origin: { ...origin, label: 'Perf (suite)' } }, later(-10))
    await seed('perf-1', { origin: { ...origin, label: 'Perf' } }, later(-20))
    await seed('sans-lot', { origin: { ...origin, batchId: null } }, later(-5))
    await seed('lot-camille', {
      scope: { kind: 'personal', owner: 'camille' },
      origin: { ...origin, batchId: 'batch-camille' },
    })
    expect((await store.facets(BRICE, null, ALL_STATUSES)).batches).toEqual([
      { batchId: 'batch-perf', label: 'Perf' },
      { batchId: 'batch-seo', label: 'SEO' },
    ])

    // Une modification ne déplace pas un lot ; une création, si.
    await store.apply({
      viewer: BRICE,
      slug: 'seo-1',
      command: { type: 'drop', reason: 'Obsolète' },
      actor: { kind: 'human', userId: 'brice' },
      tokenHash: null,
      at: later(1),
    })
    const ids = async (viewer = BRICE) =>
      (await store.facets(viewer, 'batch-perf', ALL_STATUSES)).batches.map(({ batchId }) => batchId)
    expect(await ids()).toEqual(['batch-perf', 'batch-seo'])
    await seed('seo-2', { origin: { ...origin, batchId: 'batch-seo', label: 'SEO 2' } }, later(2))
    expect(await ids()).toEqual(['batch-seo', 'batch-perf'])
    expect(await ids(CAMILLE)).toContain('batch-camille')
  })

  it('à création égale, libellé de la plus petite mission, comme le bloc Origine', async () => {
    const origin = newMission('x').origin
    await seed('b-mission', { id: 'mission-b', origin: { ...origin, label: 'Second' } })
    await seed('a-mission', { id: 'mission-a', origin: { ...origin, label: 'Premier' } })
    expect((await store.facets(BRICE, null, ALL_STATUSES)).batches).toEqual([
      { batchId: 'batch-perf', label: 'Premier' },
    ])
    expect((await store.batchOrigin(BRICE, 'batch-perf'))?.label).toBe('Premier')
  })

  it(`au plus ${String(MISSION_BATCH_FACET_LIMIT)} lots, les plus récemment créés`, async () => {
    const origin = newMission('x').origin
    for (let index = 0; index <= MISSION_BATCH_FACET_LIMIT; index += 1) {
      const batchId = `lot-${String(index).padStart(3, '0')}`
      await seed(batchId, { origin: { ...origin, batchId } }, later(index))
    }
    const batches = (await store.facets(BRICE, null, ALL_STATUSES)).batches
    expect(batches).toHaveLength(MISSION_BATCH_FACET_LIMIT)
    expect(batches[0]?.batchId).toBe(`lot-${String(MISSION_BATCH_FACET_LIMIT).padStart(3, '0')}`)
    expect(batches.map(({ batchId }) => batchId)).not.toContain('lot-000')
  })
})
