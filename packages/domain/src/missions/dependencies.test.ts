import { describe, expect, it } from 'vitest'

import {
  isWaiting,
  pendingPrerequisites,
  reviewDependencies,
  type FoundDependency,
  type MissionPrerequisite,
} from './dependencies.ts'
import { MISSION_MAX_DEPENDENCIES, MISSION_STATUSES, type MissionStatus } from './types.ts'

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
  const found = (slug: string, batchId: string | null = BATCH): FoundDependency => ({
    slug,
    batchId,
  })

  it('aucune dépendance : rien à redire, même sans lot', () => {
    expect(reviewDependencies([], null, [])).toEqual([])
    expect(reviewDependencies([], BATCH, [])).toEqual([])
  })

  it('missions existantes du même lot : acceptées', () => {
    expect(
      reviewDependencies(['contrat-api', 'schema'], BATCH, [found('contrat-api'), found('schema')]),
    ).toEqual([])
  })

  it('slug introuvable : unknown-dependency', () => {
    expect(reviewDependencies(['contrat-api', 'fantome'], BATCH, [found('contrat-api')])).toEqual([
      'unknown-dependency',
    ])
  })

  it('mission d’un autre lot ou sans lot : dependency-outside-batch', () => {
    expect(reviewDependencies(['a'], BATCH, [found('a', 'b-2')])).toEqual([
      'dependency-outside-batch',
    ])
    expect(reviewDependencies(['a'], BATCH, [found('a', null)])).toEqual([
      'dependency-outside-batch',
    ])
  })

  it('mission créée hors lot : aucune dépendance possible (dependency-outside-batch)', () => {
    expect(reviewDependencies(['a'], null, [found('a', null)])).toEqual([
      'dependency-outside-batch',
    ])
  })

  it('doublon : duplicate-dependency', () => {
    expect(reviewDependencies(['a', 'a'], BATCH, [found('a')])).toEqual(['duplicate-dependency'])
  })

  it(`plus de ${String(MISSION_MAX_DEPENDENCIES)} dépendances : too-many-dependencies`, () => {
    const slugs = Array.from({ length: MISSION_MAX_DEPENDENCIES + 1 }, (_, index) => `m-${index}`)
    expect(
      reviewDependencies(
        slugs,
        BATCH,
        slugs.map((slug) => found(slug)),
      ),
    ).toEqual(['too-many-dependencies'])
    const max = slugs.slice(0, MISSION_MAX_DEPENDENCIES)
    expect(
      reviewDependencies(
        max,
        BATCH,
        max.map((slug) => found(slug)),
      ),
    ).toEqual([])
  })

  it('cumule les violations, chacune une seule fois', () => {
    expect(
      reviewDependencies(['a', 'a', 'x', 'y', 'z'], BATCH, [found('a'), found('z', 'b-2')]),
    ).toEqual(['duplicate-dependency', 'unknown-dependency', 'dependency-outside-batch'])
  })
})
