/**
 * Prérequis des missions dans le store : faits lus sous verrou (prérequis non terminés, vivants) et
 * passés au cycle de vie du domaine (`take`, `expire`, `unblock`), filtres de `next`, retour des
 * transitions appliquées et « Modifier » qui retire la validation.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createMission } from '@mnemo/domain/missions/lifecycle.ts'
import {
  MISSION_EXPIRY_MS,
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
import { DrizzleMissionStore } from './DrizzleMissionStore.ts'

const MINUTE = 60 * 1000
const DAY_MINUTES = 24 * 60
const later = (minutes: number) => new Date(MISSION_NOW.getTime() + minutes * MINUTE)
const WEB_1 = sessionRef('web-1')
const RESULT: MissionResult = {
  summary: 'Contrat publié.',
  deliverables: [],
  metrics: [],
  acceptanceMet: true,
}
const HUMAN = { kind: 'human', userId: 'brice' } as const

let database: TestDatabase
let store: DrizzleMissionStore

beforeEach(async () => {
  database = await createTestDatabase({ demoMissions: false })
  store = new DrizzleMissionStore(database.db)
})

afterEach(() => database.close())

/** Mission prête créée par un humain, avec ses prérequis (slugs déjà créés). */
async function seed(
  slug: string,
  prerequisites: readonly string[] = [],
  overrides: Parameters<typeof newMission>[1] = {},
  now = MISSION_NOW,
) {
  const { mission, event } = readyMission(slug, overrides, now)
  expect(await store.create(mission, event, await found(prerequisites))).toEqual({
    kind: 'created',
  })
  return mission
}

/** « Modifier » le seul lot de la mission. */
async function moveTo(slug: string, batchId: string | null, at = later(5)) {
  const mission = await store.findBySlug(BRICE, slug)
  if (mission === null) throw new Error(`mission ${slug} attendue`)
  const { title, summary, prompt, priority, tags, suspicious, updatedAt } = mission
  return store.update({
    viewer: BRICE,
    slug,
    expectedUpdatedAt: updatedAt,
    changes: { title, summary, prompt, priority, tags, batchId, suspicious },
    at,
  })
}

/** Mission créée par une session : à valider en portée équipe, prête en portée personnelle. */
async function seedBySession(
  slug: string,
  prerequisites: readonly string[] = [],
  overrides: Parameters<typeof newMission>[1] = {},
) {
  const { mission, event } = createMission(
    newMission(slug, overrides),
    { kind: 'session', session: WEB_1 },
    MISSION_NOW,
  )
  expect(await store.create(mission, event, await found(prerequisites))).toEqual({
    kind: 'created',
  })
  return mission
}

/** Prérequis tels que le service les a relus (visibles de Brice), dans l'ordre demandé. */
async function found(slugs: readonly string[]) {
  const rows = await store.dependencies(BRICE, slugs)
  return slugs.flatMap((slug) => rows.filter((row) => row.slug === slug))
}

function idOf(slug: string): string {
  return newMission(slug).id
}

function takeSlug(slug: string, at = MISSION_NOW, session = sessionRef(`s-${slug}`)) {
  return store.take({
    viewer: BRICE,
    target: { slug },
    session,
    tokenHash: `hash-${session.sessionLabel}`,
    at,
  })
}

function takeNext(
  filters: { readonly batchId?: string | null; readonly approvedOnly?: boolean } = {},
  at = MISSION_NOW,
) {
  return store.take({
    viewer: BRICE,
    target: { next: { tags: [], repo: null, ...filters } },
    session: WEB_1,
    tokenHash: 'hash-web-1',
    at,
  })
}

/** Prend puis termine une mission ; renvoie le résultat du `complete`. */
async function complete(slug: string, at = later(5)): Promise<ApplyResult> {
  const session = sessionRef(`s-${slug}`)
  expect((await takeSlug(slug, new Date(at.getTime() - MINUTE), session)).kind).toBe('taken')
  return store.apply({
    viewer: BRICE,
    slug,
    command: { type: 'complete', result: RESULT },
    actor: { kind: 'session', session },
    tokenHash: `hash-${session.sessionLabel}`,
    at,
  })
}

function drop(slug: string, at = later(1)) {
  return store.apply({
    viewer: BRICE,
    slug,
    command: { type: 'drop', reason: 'Obsolète' },
    actor: HUMAN,
    tokenHash: null,
    at,
  })
}

function reject(slug: string) {
  return store.apply({
    viewer: BRICE,
    slug,
    command: { type: 'reject', reason: 'Hors sujet' },
    actor: HUMAN,
    tokenHash: null,
    at: later(1),
  })
}

function takenSlug(result: TakeResult): string {
  if (result.kind !== 'taken') throw new Error(`prise attendue, obtenu ${result.kind}`)
  return result.mission.slug
}

function unblockedOf(result: ApplyResult): string[] {
  if (result.kind !== 'applied') throw new Error(`transition attendue, obtenu ${result.kind}`)
  return result.unblocked.map((applied) => applied.mission.slug)
}

async function eventTypes(slug: string): Promise<string[]> {
  return (await store.events(idOf(slug))).map((event) => event.type)
}

describe('DrizzleMissionStore : création avec prérequis', () => {
  it('écrit les prérequis dans la transaction de la création et les relit (slug, titre, statut)', async () => {
    await seed('contrat-api')
    await seed('maquette')
    await seed('ios', ['contrat-api', 'maquette'])
    expect(await store.prerequisites(idOf('ios'))).toEqual([
      { slug: 'contrat-api', title: 'Mission contrat-api', status: 'ready' },
      { slug: 'maquette', title: 'Mission maquette', status: 'ready' },
    ])
    expect(await store.prerequisites(idOf('contrat-api'))).toEqual([])
  })

  it('un slug pris n’écrit aucun prérequis', async () => {
    await seed('contrat-api')
    await seed('ios')
    const { mission, event } = readyMission('ios', { id: 'autre-id' })
    expect(await store.create(mission, event, await found(['contrat-api']))).toEqual({
      kind: 'slug-taken',
    })
    expect(await store.prerequisites('autre-id')).toEqual([])
  })

  it('dependencies : missions visibles citées, avec leur lot et leur statut', async () => {
    await seed('contrat-api')
    await seed('perso-camille', [], { scope: { kind: 'personal', owner: 'camille' } })
    await seed('autre-lot', [], { origin: { ...newMission('x').origin, batchId: 'batch-seo' } })
    const rows = await store.dependencies(BRICE, [
      'contrat-api',
      'perso-camille',
      'autre-lot',
      'inconnue',
    ])
    const TEAM = { kind: 'team', team: 'allovoisins' }
    expect([...rows].sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
      {
        id: idOf('autre-lot'),
        slug: 'autre-lot',
        batchId: 'batch-seo',
        status: 'ready',
        scope: TEAM,
      },
      {
        id: idOf('contrat-api'),
        slug: 'contrat-api',
        batchId: 'batch-perf',
        status: 'ready',
        scope: TEAM,
      },
    ])
    expect(await store.dependencies(CAMILLE, ['perso-camille'])).toHaveLength(1)
    expect(await store.dependencies(BRICE, [])).toEqual([])
  })
})

describe('DrizzleMissionStore : prérequis changés pendant la création', () => {
  it('un prérequis fermé depuis la revue : rien n’est créé, les faits relus sont renvoyés', async () => {
    await seed('contrat-api')
    const reviewed = await found(['contrat-api'])
    await drop('contrat-api')
    const { mission, event } = readyMission('ios')
    const result = await store.create(mission, event, reviewed)
    expect(result).toMatchObject({
      kind: 'prerequisites-changed',
      found: [{ slug: 'contrat-api', status: 'dropped' }],
    })
    expect(await store.findBySlug(BRICE, 'ios')).toBeNull()
  })

  it('un prérequis passé dans un autre lot depuis la revue : rien n’est créé', async () => {
    await seed('contrat-api')
    const reviewed = await found(['contrat-api'])
    expect(await moveTo('contrat-api', 'autre-lot')).toMatchObject({ kind: 'updated' })
    const { mission, event } = readyMission('ios')
    expect(await store.create(mission, event, reviewed)).toMatchObject({
      kind: 'prerequisites-changed',
      found: [{ slug: 'contrat-api', batchId: 'autre-lot' }],
    })
  })

  it('un prérequis disparu depuis la revue (rejeté) : faits relus sans lui, aucune erreur de clé', async () => {
    await seedBySession('contrat-api')
    const reviewed = await found(['contrat-api'])
    await reject('contrat-api')
    const { mission, event } = readyMission('ios')
    expect(await store.create(mission, event, reviewed)).toEqual({
      kind: 'prerequisites-changed',
      found: [],
    })
    expect(await store.findBySlug(BRICE, 'ios')).toBeNull()
  })
})

describe('DrizzleMissionStore : rejet d’un prérequis', () => {
  it('une mission à valider dont d’autres dépendent ne se rejette pas (has-dependents)', async () => {
    await seedBySession('contrat-api')
    await seedBySession('ios', ['contrat-api'])
    expect(await reject('contrat-api')).toMatchObject({
      kind: 'refused',
      error: { rejection: 'has-dependents', command: 'reject' },
    })
    expect((await store.findBySlug(BRICE, 'contrat-api'))?.status).toBe('draft')
  })

  it('la dépendante se rejette ; son prérequis peut ensuite l’être aussi', async () => {
    await seedBySession('contrat-api')
    await seedBySession('ios', ['contrat-api'])
    expect((await reject('ios')).kind).toBe('applied')
    expect(await store.prerequisites(idOf('ios'))).toEqual([])
    expect((await reject('contrat-api')).kind).toBe('applied')
  })
})

describe('DrizzleMissionStore : prise d’une mission en attente', () => {
  it('next saute une mission en attente et prend son prérequis', async () => {
    await seed('ios', [], { priority: 'P3' })
    await seed('web', ['ios'], { priority: 'P1' })
    expect(takenSlug(await takeNext())).toBe('ios')
    expect((await takeNext()).kind).toBe('empty')
  })

  it('take par slug d’une mission en attente : refusé (prerequisites-pending)', async () => {
    await seed('contrat-api')
    await seed('ios', ['contrat-api'])
    expect(await takeSlug('ios')).toMatchObject({
      kind: 'refused',
      error: { rejection: 'prerequisites-pending', command: 'take' },
    })
    expect((await store.findBySlug(BRICE, 'ios'))?.status).toBe('ready')
  })

  it('un prérequis abandonné bloque toujours la prise', async () => {
    await seed('contrat-api')
    await seed('ios', ['contrat-api'])
    await drop('contrat-api')
    expect(await takeSlug('ios')).toMatchObject({ error: { rejection: 'prerequisites-pending' } })
    expect((await takeNext()).kind).toBe('empty')
  })

  it('une fois le prérequis terminé, la mission se prend (next et slug)', async () => {
    await seed('contrat-api')
    await seed('ios', ['contrat-api'])
    await seed('android', ['contrat-api'])
    await complete('contrat-api')
    expect(takenSlug(await takeNext({}, later(10)))).toBe('android')
    expect(takenSlug(await takeSlug('ios', later(10)))).toBe('ios')
  })
})

describe('DrizzleMissionStore : filtres de next', () => {
  it('batch : seulement les missions du lot', async () => {
    await seed('seo', [], {
      priority: 'P1',
      origin: { ...newMission('x').origin, batchId: 'batch-seo' },
    })
    await seed('perf', [], { priority: 'P3' })
    expect(takenSlug(await takeNext({ batchId: 'batch-perf' }))).toBe('perf')
    expect((await takeNext({ batchId: 'batch-perf' })).kind).toBe('empty')
    expect(takenSlug(await takeNext({ batchId: null }))).toBe('seo')
  })

  it('approvedOnly : validée par un humain, ou créée par un humain', async () => {
    // Session + portée personnelle : prête sans validation humaine.
    await seedBySession('sans-accord', [], {
      priority: 'P1',
      scope: { kind: 'personal', owner: 'brice' },
    })
    await seedBySession('validee', [], { priority: 'P2' })
    await store.apply({
      viewer: BRICE,
      slug: 'validee',
      command: { type: 'validate' },
      actor: HUMAN,
      tokenHash: null,
      at: later(1),
    })
    await seed('humaine', [], {
      priority: 'P3',
      origin: { ...newMission('x').origin, session: null },
    })
    expect(takenSlug(await takeNext({ approvedOnly: true }, later(2)))).toBe('validee')
    expect(takenSlug(await takeNext({ approvedOnly: true }, later(2)))).toBe('humaine')
    expect((await takeNext({ approvedOnly: true }, later(2))).kind).toBe('empty')
    expect(takenSlug(await takeNext({ approvedOnly: false }, later(2)))).toBe('sans-accord')
  })
})

describe('DrizzleMissionStore : déblocage au complete', () => {
  it('débloque au dernier prérequis terminé seulement, une fois, échéance repoussée', async () => {
    await seed('contrat-api')
    await seed('maquette')
    const ios = await seed('ios', ['contrat-api', 'maquette'])
    expect(unblockedOf(await complete('contrat-api', later(5)))).toEqual([])
    expect(await eventTypes('ios')).toEqual(['created'])

    const at = later(10 * DAY_MINUTES)
    const result = await complete('maquette', at)
    if (result.kind !== 'applied') throw new Error(result.kind)
    expect(result.unblocked).toHaveLength(1)
    const [unblocked] = result.unblocked
    expect(unblocked?.event).toMatchObject({
      type: 'unblocked',
      missionSlug: 'ios',
      actor: { system: 'job' },
      at: at.toISOString(),
    })
    const expiresAt = new Date(at.getTime() + MISSION_EXPIRY_MS).toISOString()
    expect(unblocked?.mission).toMatchObject({ slug: 'ios', status: 'ready', expiresAt })
    const reread = await store.findBySlug(BRICE, 'ios')
    expect(reread?.expiresAt).toBe(expiresAt)
    expect(reread?.expiresAt).not.toBe(ios.expiresAt)
    expect(await eventTypes('ios')).toEqual(['created', 'unblocked'])
  })

  it('ne débloque pas une dépendante qui n’est pas prête (à valider)', async () => {
    await seed('contrat-api')
    await seedBySession('ios', ['contrat-api'])
    expect(unblockedOf(await complete('contrat-api'))).toEqual([])
    expect(await eventTypes('ios')).toEqual(['created'])
  })
})

describe('DrizzleMissionStore : balayage et prérequis', () => {
  const DUE = later(14 * DAY_MINUTES + 1)

  it('une mission prête avec un prérequis vivant n’expire pas à son échéance', async () => {
    await seed('contrat-api', [], {}, later(10))
    await seed('ios', ['contrat-api'])
    const swept = await store.expireDue(DUE)
    expect(swept.applied).toEqual([])
    expect((await store.findBySlug(BRICE, 'ios'))?.status).toBe('ready')
  })

  it('une mission prête dont le prérequis est abandonné expire à son échéance', async () => {
    await seed('contrat-api', [], {}, later(10))
    await seed('ios', ['contrat-api'])
    await drop('contrat-api')
    const swept = await store.expireDue(DUE)
    expect(swept.applied.map(({ mission, event }) => [mission.slug, event.type])).toEqual([
      ['ios', 'expired'],
    ])
    expect((await store.findBySlug(BRICE, 'ios'))?.status).toBe('expired')
  })

  it('renvoie les transitions appliquées (libération puis expiration), mission et événement', async () => {
    await seed('prise')
    await seed('oubliee', [], {}, later(-14 * DAY_MINUTES + 10))
    await takeSlug('prise')
    const swept = await store.expireDue(later(31))
    expect(
      swept.applied.map(({ mission, event }) => [mission.slug, mission.status, event.type]),
    ).toEqual([
      ['prise', 'ready', 'released'],
      ['oubliee', 'expired', 'expired'],
    ])
  })

  it('prérequis terminés sans déblocage (validée après coup) : débloquée avant l’expiration', async () => {
    await seed('contrat-api')
    await seedBySession('ios', ['contrat-api'])
    await complete('contrat-api')
    await store.apply({
      viewer: BRICE,
      slug: 'ios',
      command: { type: 'validate' },
      actor: HUMAN,
      tokenHash: null,
      at: later(10),
    })
    const swept = await store.expireDue(DUE)
    expect(swept.applied.map(({ mission, event }) => [mission.slug, event.type])).toEqual([
      ['ios', 'unblocked'],
    ])
    const ios = await store.findBySlug(BRICE, 'ios')
    expect(ios?.status).toBe('ready')
    expect(ios?.expiresAt).toBe(new Date(DUE.getTime() + MISSION_EXPIRY_MS).toISOString())
    // Déjà débloquée : à la nouvelle échéance, elle expire.
    const next = await store.expireDue(new Date(DUE.getTime() + MISSION_EXPIRY_MS))
    expect(next.applied.map(({ event }) => event.type)).toEqual(['expired'])
  })

  it('un prérequis déjà terminé à la création ne repousse pas l’échéance', async () => {
    await seed('contrat-api')
    await complete('contrat-api')
    await seed('ios', ['contrat-api'], {}, later(10))
    const swept = await store.expireDue(later(14 * DAY_MINUTES + 11))
    expect(swept.applied.map(({ mission, event }) => [mission.slug, event.type])).toEqual([
      ['ios', 'expired'],
    ])
  })

  it('take balaye aussi, et renvoie les transitions balayées', async () => {
    await seed('oubliee', [], {}, later(-14 * DAY_MINUTES))
    await seed('fraiche')
    const result = await takeNext({}, later(1))
    expect(takenSlug(result)).toBe('fraiche')
    expect(result.swept.map(({ mission, event }) => [mission.slug, event.type])).toEqual([
      ['oubliee', 'expired'],
    ])
  })
})

describe('DrizzleMissionStore : lectures avec prérequis', () => {
  it('la file porte dependsOn et waiting, en une requête groupée pour toutes les missions', async () => {
    await seed('contrat-api')
    await seed('ios', ['contrat-api'])
    await seed('android', ['contrat-api'])
    const capture = database.captureQueries()
    const { missions } = await store.list(BRICE, {
      tags: [],
      repo: null,
      batchId: null,
      statuses: MISSION_FILTER_STATUSES.all,
      archiveLimit: null,
    })
    const dependencyReads = capture.queries.filter((source) =>
      source.includes('from "mission_dependencies"'),
    )
    capture.stop()
    expect(dependencyReads).toHaveLength(1)
    const bySlug = new Map(missions.map((mission) => [mission.slug, mission]))
    expect(bySlug.get('ios')).toMatchObject({
      dependsOn: [{ slug: 'contrat-api', title: 'Mission contrat-api', status: 'ready' }],
      waiting: true,
    })
    expect(bySlug.get('contrat-api')).toMatchObject({ dependsOn: [], waiting: false })
  })
})

describe('DrizzleMissionStore : « Modifier » une mission validée', () => {
  it('une mission prête validée modifiée repasse à valider, sans validation', async () => {
    await seedBySession('ios')
    const validated = await store.apply({
      viewer: BRICE,
      slug: 'ios',
      command: { type: 'validate' },
      actor: HUMAN,
      tokenHash: null,
      at: later(1),
    })
    if (validated.kind !== 'applied' || validated.transition.kind !== 'updated') {
      throw new Error('validation attendue')
    }
    const mission = validated.transition.mission
    const result = await store.update({
      viewer: BRICE,
      slug: 'ios',
      expectedUpdatedAt: mission.updatedAt,
      changes: {
        title: mission.title,
        summary: mission.summary,
        prompt: `${mission.prompt}\nPrécision.`,
        priority: mission.priority,
        tags: mission.tags,
        batchId: mission.origin.batchId,
        suspicious: false,
      },
      at: later(5),
    })
    expect(result).toMatchObject({
      kind: 'updated',
      mission: { status: 'draft', validation: null, updatedAt: later(5).toISOString() },
    })
    const reread = await store.findBySlug(BRICE, 'ios')
    expect(reread).toMatchObject({ status: 'draft', validation: null })
    expect((await store.events(idOf('ios'))).at(-1)).toMatchObject({
      type: 'edited',
      detail: 'prompt (validation retirée)',
    })
  })

  it('rien de changé : la validation reste, aucun événement', async () => {
    await seedBySession('ios')
    const validated = await store.apply({
      viewer: BRICE,
      slug: 'ios',
      command: { type: 'validate' },
      actor: HUMAN,
      tokenHash: null,
      at: later(1),
    })
    if (validated.kind !== 'applied' || validated.transition.kind !== 'updated') {
      throw new Error('validation attendue')
    }
    const mission = validated.transition.mission
    const result = await store.update({
      viewer: BRICE,
      slug: 'ios',
      expectedUpdatedAt: mission.updatedAt,
      changes: { ...mission, batchId: mission.origin.batchId, suspicious: false },
      at: later(5),
    })
    expect(result).toMatchObject({ kind: 'updated', mission: { status: 'ready' } })
    expect((await store.findBySlug(BRICE, 'ios'))?.validation).not.toBeNull()
    expect(await eventTypes('ios')).toEqual(['created', 'validated'])
  })
})

describe('DrizzleMissionStore : changement de lot', () => {
  it('écrit le lot et la date d’entrée ; la mission se prend dans son nouveau lot', async () => {
    await seed('ios')
    expect(await moveTo('ios', 'github-issues')).toMatchObject({ kind: 'updated' })
    expect(await store.findBySlug(BRICE, 'ios')).toMatchObject({
      status: 'ready',
      origin: { batchId: 'github-issues' },
      createdAt: MISSION_NOW.toISOString(),
      batchedAt: later(5).toISOString(),
    })
    expect(await moveTo('ios', null, later(6))).toMatchObject({ kind: 'updated' })
    expect(await store.findBySlug(BRICE, 'ios')).toMatchObject({
      origin: { batchId: null },
      batchedAt: null,
    })
  })

  it('refusé pour une mission qui a un prérequis, comme pour ce prérequis : rien n’est écrit', async () => {
    await seed('contrat-api')
    await seed('ios', ['contrat-api'])
    for (const slug of ['contrat-api', 'ios']) {
      expect(await moveTo(slug, 'autre-lot')).toEqual({
        kind: 'rejected',
        violations: ['batch-locked'],
      })
      expect((await store.findBySlug(BRICE, slug))?.origin.batchId).toBe('batch-perf')
      expect(await eventTypes(slug)).toEqual(['created'])
    }
  })

  it('une mission plus ancienne déplacée dans un lot ne change ni son libellé ni son origine', async () => {
    const origin = { ...newMission('x').origin }
    await seed(
      'vieille',
      [],
      { origin: { ...origin, label: 'Ancienne', batchId: null } },
      later(-60),
    )
    await seed('recente', [], { origin: { ...origin, label: 'Issues GitHub', batchId: 'issues' } })
    await moveTo('vieille', 'issues')
    expect(await store.batchOrigin(BRICE, 'issues')).toMatchObject({ label: 'Issues GitHub' })
    expect((await store.facets(BRICE, null, MISSION_FILTER_STATUSES.all)).batches).toEqual([
      { batchId: 'issues', label: 'Issues GitHub' },
    ])
  })
})
