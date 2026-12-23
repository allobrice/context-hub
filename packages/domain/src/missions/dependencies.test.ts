import { describe, expect, it } from 'vitest'

import {
  isWaiting,
  livePrerequisites,
  pendingPrerequisites,
  reviewBatchChange,
  reviewDependencies,
  type FoundDependency,
  type MissionPrerequisite,
} from './dependencies.ts'
import type { Scope } from '../context/types.ts'
import { transition } from './lifecycle.ts'
import {
  MISSION_EXPIRY_MS,
  MISSION_MAX_DEPENDENCIES,
  MISSION_STATUSES,
  type MissionCore,
  type MissionStatus,
  type ReadyMission,
} from './types.ts'

/** Mission prête créée à l'instant 0 : son échéance tombe à `MISSION_EXPIRY_MS`. */
function missionFixture(): MissionCore {
  return {
    id: 'm-1',
    slug: 'ios-ecran',
    title: 'Écran iOS',
    summary: 'Implémenter l’écran',
    prompt: '## Objectif',
    priority: 'P2',
    tags: [],
    scope: { kind: 'team', team: 'mobile' },
    origin: { label: 'Feature', batchId: 'b-1', session: null, createdBy: 'u-lead' },
    codeRef: { repo: 'allovoisins/ios', commit: 'abc1234', files: [] },
    freshness: null,
    linkedContextIds: [],
    workspaceId: null,
    suspicious: false,
    createdAt: new Date(0).toISOString(),
    batchedAt: null,
    expiresAt: new Date(MISSION_EXPIRY_MS).toISOString(),
    updatedAt: new Date(0).toISOString(),
  }
}

const prerequisite = (slug: string, status: MissionStatus): MissionPrerequisite => ({
  slug,
  title: `Mission ${slug}`,
  status,
})

describe('pendingPrerequisites', () => {
  it('garde les prérequis dont le statut n’est pas done, dans l’ordre', () => {
    const prereqs = [
      prerequisite('contrat-api', 'in_progress'),
      prerequisite('schema', 'done'),
      prerequisite('maquette', 'ready'),
    ]
    expect(pendingPrerequisites(prereqs)).toEqual([prereqs[0], prereqs[2]])
  })

  it.each(MISSION_STATUSES.filter((status) => status !== 'done'))(
    'un prérequis %s n’est pas terminé',
    (status) => {
      expect(pendingPrerequisites([prerequisite('a', status)])).toHaveLength(1)
    },
  )

  it('aucun prérequis : rien en attente', () => {
    expect(pendingPrerequisites([])).toEqual([])
  })
})

describe('livePrerequisites', () => {
  it.each(['draft', 'ready', 'in_progress'] as const)('un prérequis %s est vivant', (status) => {
    expect(livePrerequisites([prerequisite('a', status)])).toHaveLength(1)
  })

  it.each(['done', 'dropped', 'expired'] as const)(
    'un prérequis %s ne l’est plus : il ne bloque pas l’expiration',
    (status) => {
      expect(livePrerequisites([prerequisite('a', status)])).toEqual([])
    },
  )

  it('garde l’ordre reçu', () => {
    const prereqs = [
      prerequisite('a', 'in_progress'),
      prerequisite('b', 'dropped'),
      prerequisite('c', 'ready'),
    ]
    expect(livePrerequisites(prereqs)).toEqual([prereqs[0], prereqs[2]])
  })
})

describe('expiration d’une mission prête selon ses prérequis (livePrerequisites → expire)', () => {
  const due = new Date(MISSION_EXPIRY_MS)
  const ready: ReadyMission = {
    ...missionFixture(),
    status: 'ready',
    validation: null,
    claim: null,
    result: null,
    dropReason: null,
    closedAt: null,
  }
  const expireWith = (prereqs: readonly MissionPrerequisite[]) =>
    transition(
      ready,
      { type: 'expire', livePrerequisites: livePrerequisites(prereqs).length },
      { kind: 'job' },
      due,
    )

  it.each(['dropped', 'expired'] as const)(
    'prérequis %s : la mission expire à son échéance',
    (status) => {
      const result = expireWith([prerequisite('a', status)])
      expect(result.ok && result.value.kind === 'updated' && result.value.mission.status).toBe(
        'expired',
      )
    },
  )

  it('prérequis in_progress : la mission n’expire pas', () => {
    const result = expireWith([prerequisite('a', 'in_progress')])
    expect(result.ok ? null : result.error.rejection).toBe('not-due')
  })
})

describe('isWaiting', () => {
  const open = [prerequisite('contrat-api', 'in_progress'), prerequisite('schema', 'done')]
  const closed = [prerequisite('schema', 'done')]

  it('prête avec au moins un prérequis non terminé : en attente', () => {
    expect(isWaiting({ status: 'ready' }, open)).toBe(true)
  })

  it('prête, prérequis tous terminés ou absents : pas en attente', () => {
    expect(isWaiting({ status: 'ready' }, closed)).toBe(false)
    expect(isWaiting({ status: 'ready' }, [])).toBe(false)
  })

  it.each(MISSION_STATUSES.filter((status) => status !== 'ready'))(
    '%s : jamais en attente (l’attente ne concerne qu’une mission prête)',
    (status) => {
      expect(isWaiting({ status }, open)).toBe(false)
    },
  )
})

describe('reviewDependencies', () => {
  const BATCH = 'b-1'
  const TEAM: Scope = { kind: 'team', team: 'mobile' }
  const found = (
    slug: string,
    batchId: string | null = BATCH,
    status: MissionStatus = 'ready',
    scope: Scope = TEAM,
  ): FoundDependency => ({ slug, batchId, status, scope })

  it('aucune dépendance : rien à redire, même sans lot', () => {
    expect(reviewDependencies([], null, TEAM, [])).toEqual([])
    expect(reviewDependencies([], BATCH, TEAM, [])).toEqual([])
  })

  it('missions existantes du même lot : acceptées', () => {
    expect(
      reviewDependencies(['contrat-api', 'schema'], BATCH, TEAM, [
        found('contrat-api'),
        found('schema'),
      ]),
    ).toEqual([])
  })

  it('slug introuvable : unknown-dependency', () => {
    expect(
      reviewDependencies(['contrat-api', 'fantome'], BATCH, TEAM, [found('contrat-api')]),
    ).toEqual(['unknown-dependency'])
  })

  it('mission d’un autre lot ou sans lot : dependency-outside-batch', () => {
    expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', 'b-2')])).toEqual([
      'dependency-outside-batch',
    ])
    expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', null)])).toEqual([
      'dependency-outside-batch',
    ])
  })

  it('mission créée hors lot : aucune dépendance possible (dependency-outside-batch)', () => {
    expect(reviewDependencies(['a'], null, TEAM, [found('a', null)])).toEqual([
      'dependency-outside-batch',
    ])
  })

  it.each(['draft', 'ready', 'in_progress', 'done'] as const)(
    'prérequis %s : accepté (il peut encore aboutir, ou a abouti)',
    (status) => {
      expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', BATCH, status)])).toEqual([])
    },
  )

  it.each(['expired', 'dropped'] as const)(
    'prérequis %s : dependency-closed (la mission ne pourrait jamais être prise)',
    (status) => {
      expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', BATCH, status)])).toEqual([
        'dependency-closed',
      ])
    },
  )

  it('prérequis clos d’un autre lot : seule la violation de lot est relevée', () => {
    expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', 'b-2', 'expired')])).toEqual([
      'dependency-outside-batch',
    ])
  })

  it('mission d’une autre portée : dependency-outside-scope (son titre fuirait vers le lecteur)', () => {
    const personal: Scope = { kind: 'personal', owner: 'u-lead' }
    expect(reviewDependencies(['a'], BATCH, TEAM, [found('a', BATCH, 'ready', personal)])).toEqual([
      'dependency-outside-scope',
    ])
    expect(
      reviewDependencies(['a'], BATCH, TEAM, [
        found('a', BATCH, 'ready', { kind: 'team', team: 'web' }),
      ]),
    ).toEqual(['dependency-outside-scope'])
    expect(
      reviewDependencies(['a'], BATCH, personal, [
        found('a', BATCH, 'ready', { kind: 'personal', owner: 'u-autre' }),
      ]),
    ).toEqual(['dependency-outside-scope'])
    expect(
      reviewDependencies(['a'], BATCH, personal, [found('a', BATCH, 'ready', personal)]),
    ).toEqual([])
  })

  it('doublon : duplicate-dependency', () => {
    expect(reviewDependencies(['a', 'a'], BATCH, TEAM, [found('a')])).toEqual([
      'duplicate-dependency',
    ])
  })

  it(`plus de ${String(MISSION_MAX_DEPENDENCIES)} dépendances : too-many-dependencies`, () => {
    const slugs = Array.from({ length: MISSION_MAX_DEPENDENCIES + 1 }, (_, index) => `m-${index}`)
    expect(
      reviewDependencies(
        slugs,
        BATCH,
        TEAM,
        slugs.map((slug) => found(slug)),
      ),
    ).toEqual(['too-many-dependencies'])
    const max = slugs.slice(0, MISSION_MAX_DEPENDENCIES)
    expect(
      reviewDependencies(
        max,
        BATCH,
        TEAM,
        max.map((slug) => found(slug)),
      ),
    ).toEqual([])
  })

  it('cumule les violations, chacune une seule fois', () => {
    expect(
      reviewDependencies(['a', 'a', 'x', 'y', 'z'], BATCH, TEAM, [found('a'), found('z', 'b-2')]),
    ).toEqual(['duplicate-dependency', 'unknown-dependency', 'dependency-outside-batch'])
  })
})

describe('reviewBatchChange', () => {
  it.each([
    ['lot changé sans lien', 'b-1', 'b-2', 0, []],
    ['lot changé avec un lien', 'b-1', 'b-2', 1, ['batch-locked']],
    ['sortie du lot avec un lien', 'b-1', null, 1, ['batch-locked']],
    ['même lot avec des liens', 'b-1', 'b-1', 3, []],
  ])('%s', (_label, before, after, links, expected) => {
    expect(reviewBatchChange(before, after, links)).toEqual(expected)
  })
})
