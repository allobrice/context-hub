import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MISSION_QUERY,
  facetValues,
  nextCommand,
  parseMissionParams,
  toBatchOptions,
  toggleTag,
  writeMissionParams,
} from './missionParams.ts'

describe('parseMissionParams', () => {
  it('sans paramètre : file « À traiter », sans filtre', () => {
    expect(parseMissionParams(new URLSearchParams())).toEqual(DEFAULT_MISSION_QUERY)
  })

  it('lit filtre, tags, repo et lot', () => {
    const query = parseMissionParams(
      new URLSearchParams(
        'filter=archived&tags=perf,lcp&repo=allovoisins/front&batch=audit-perf-home-2026-11',
      ),
    )
    expect(query).toEqual({
      filter: 'archived',
      tags: ['perf', 'lcp'],
      repo: 'allovoisins/front',
      batchId: 'audit-perf-home-2026-11',
    })
  })

  it('ignore un filtre inconnu, les tags vides ou en double et les valeurs blanches', () => {
    const query = parseMissionParams(new URLSearchParams('filter=bogus&tags=perf,,perf, &repo=%20'))
    expect(query).toEqual({ ...DEFAULT_MISSION_QUERY, tags: ['perf'] })
  })
})

describe('parseMissionParams : alias status de SPEC §1', () => {
  const filterOf = (search: string) => parseMissionParams(new URLSearchParams(search)).filter

  it('active → todo, draft → to_validate, ready / archived / all inchangés', () => {
    expect(filterOf('status=active')).toBe('todo')
    expect(filterOf('status=draft')).toBe('to_validate')
    expect(filterOf('status=ready')).toBe('ready')
    expect(filterOf('status=archived')).toBe('archived')
    expect(filterOf('status=all')).toBe('all')
  })

  it('filter reste prioritaire ; alias inconnu ignoré', () => {
    expect(filterOf('filter=ready&status=draft')).toBe('ready')
    expect(filterOf('filter=inconnu&status=draft')).toBe('to_validate')
    expect(filterOf('status=constructor')).toBe('todo')
    expect(filterOf('status=inconnu')).toBe('todo')
  })

  it('n’est jamais réécrit : remplacé par filter à la première modification', () => {
    const base = new URLSearchParams('status=draft&mock=demo')
    const written = writeMissionParams({ ...parseMissionParams(base), filter: 'ready' }, base)
    expect(written.toString()).toBe('mock=demo&filter=ready')
  })
})

describe('writeMissionParams', () => {
  it('omet les valeurs par défaut', () => {
    expect(writeMissionParams(DEFAULT_MISSION_QUERY).toString()).toBe('')
  })

  it('écrit chaque filtre actif', () => {
    const params = writeMissionParams({
      filter: 'ready',
      tags: ['perf', 'lcp'],
      repo: 'allovoisins/front',
      batchId: 'lot-1',
    })
    expect(Object.fromEntries(params)).toEqual({
      filter: 'ready',
      tags: 'perf,lcp',
      repo: 'allovoisins/front',
      batch: 'lot-1',
    })
  })

  it('conserve les paramètres inconnus et retire les filtres levés', () => {
    const base = new URLSearchParams('mock=loading&filter=all&tags=perf&repo=r')
    const params = writeMissionParams(DEFAULT_MISSION_QUERY, base)
    expect(params.toString()).toBe('mock=loading')
    expect(base.toString()).toBe('mock=loading&filter=all&tags=perf&repo=r')
  })

  it('aller-retour sans perte', () => {
    const query = { filter: 'to_validate', tags: ['perf'], repo: null, batchId: 'b' } as const
    expect(parseMissionParams(writeMissionParams(query))).toEqual(query)
  })
})

describe('toggleTag', () => {
  it('ajoute un tag absent, retire un tag présent', () => {
    expect(toggleTag(['perf'], 'lcp')).toEqual(['perf', 'lcp'])
    expect(toggleTag(['perf', 'lcp'], 'perf')).toEqual(['lcp'])
  })
})

describe('nextCommand', () => {
  it('reprend les tags filtrés, ou la commande seule', () => {
    expect(nextCommand(['perf'])).toBe('/context-hub:next perf')
    expect(nextCommand(['perf', 'lcp'])).toBe('/context-hub:next perf lcp')
    expect(nextCommand([])).toBe('/context-hub:next')
  })
})

describe('facetValues', () => {
  it('fusionne valeurs affichées et sélectionnées, triées et sans doublon', () => {
    expect(facetValues(['perf', 'lcp', 'perf'], ['bundle', 'lcp'])).toEqual([
      'bundle',
      'lcp',
      'perf',
    ])
  })
})

describe('toBatchOptions', () => {
  const lots = [
    { batchId: 'lot-b', label: 'Audit B' },
    { batchId: 'lot-a', label: 'Audit A' },
  ]

  it('garde l’ordre servi, libellé d’origine, sans identifiant quand les libellés diffèrent', () => {
    expect(toBatchOptions(lots, 'lot-a')).toEqual([
      { value: 'lot-b', label: 'Audit B' },
      { value: 'lot-a', label: 'Audit A' },
    ])
  })

  it('libellés partagés : identifiant en secondaire', () => {
    expect(
      toBatchOptions(
        [
          { batchId: 'lot-2', label: 'Audit' },
          { batchId: 'lot-1', label: 'Audit' },
        ],
        null,
      ),
    ).toEqual([
      { value: 'lot-2', label: 'Audit', meta: 'lot-2' },
      { value: 'lot-1', label: 'Audit', meta: 'lot-1' },
    ])
  })

  it('lot choisi absent des facettes : ajouté en dernier, nommé par son identifiant', () => {
    expect(toBatchOptions(lots, 'lot-inconnu').at(-1)).toEqual({
      value: 'lot-inconnu',
      label: 'lot-inconnu',
    })
  })

  it('lot choisi dans « Toutes » puis onglet « À traiter » qui ne le propose plus : option gardée, tags et repo aussi', () => {
    const todoFacets = { tags: ['perf'], repos: ['demo/vivant'], batches: [lots[0]] }
    expect(
      toBatchOptions(
        todoFacets.batches.flatMap((lot) => (lot ? [lot] : [])),
        'lot-a',
      ),
    ).toEqual([
      { value: 'lot-b', label: 'Audit B' },
      { value: 'lot-a', label: 'lot-a' },
    ])
    expect(facetValues(todoFacets.tags, ['ancien'])).toEqual(['ancien', 'perf'])
    expect(facetValues(todoFacets.repos, ['demo/clos'])).toEqual(['demo/clos', 'demo/vivant'])
  })
})
