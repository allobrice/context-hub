import { matchQuery, QueryClient, type QueryKey } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import type { LiveDomain } from '@mnemo/domain/live/events.ts'
import type { LiveEvent } from '../../../application/ports/LiveUpdates.ts'
import { invalidationFilters } from './liveInvalidation.ts'

const OVERVIEW: QueryKey = ['workspace', 'overview']
const CONTEXTS: QueryKey = ['contexts', 'list', { q: 'nuxt' }]
const TAXONOMY: QueryKey = ['taxonomy', 'tags']
const WS_LIST: QueryKey = ['workspaces', 'list', {}]
const WS_DETAIL: QueryKey = ['workspaces', 'detail', 'migration-auth']
const WS_JOURNAL: QueryKey = ['workspaces', 'journal', 'migration-auth']
const WS_TAIL: QueryKey = ['workspaces', 'tail', 'migration-auth']
const MISSIONS: QueryKey = ['missions', 'list', {}]
/** Accueil « À traiter » : questions ouvertes et mes brouillons. */
const QUESTIONS: QueryKey = ['workspaces', 'questions']
const DRAFTS: QueryKey = ['contexts', 'drafts', 'mine']
const ALL = [
  OVERVIEW,
  CONTEXTS,
  DRAFTS,
  TAXONOMY,
  WS_LIST,
  WS_DETAIL,
  WS_JOURNAL,
  WS_TAIL,
  QUESTIONS,
  MISSIONS,
]

/** Clés d'exemple invalidées par l'événement (requêtes réelles d'un cache, pour `matchQuery`). */
function invalidated(event: LiveEvent, paused: readonly LiveDomain[] = []): QueryKey[] {
  const client = new QueryClient()
  const filters = invalidationFilters(event, paused)
  return ALL.filter((queryKey) => {
    const query = client.getQueryCache().build(client, { queryKey })
    return filters.some((filter) => matchQuery(filter, query))
  })
}

describe('invalidationFilters', () => {
  it('contexts : contextes, brouillons de l’accueil et vue d’ensemble', () => {
    expect(invalidated({ kind: 'changed', domains: ['contexts'] })).toEqual([
      OVERVIEW,
      CONTEXTS,
      DRAFTS,
    ])
  })

  it('taxonomy : taxonomie et vue d’ensemble', () => {
    expect(invalidated({ kind: 'changed', domains: ['taxonomy'] })).toEqual([OVERVIEW, TAXONOMY])
  })

  it('workspaces : liste, détail, questions de l’accueil, vue d’ensemble, jamais journal ni tail', () => {
    expect(invalidated({ kind: 'changed', domains: ['workspaces'] })).toEqual([
      OVERVIEW,
      WS_LIST,
      WS_DETAIL,
      QUESTIONS,
    ])
  })

  it('journal : seulement tail (ni journal, ni vue d’ensemble : une note ne change aucun compteur)', () => {
    expect(invalidated({ kind: 'changed', domains: ['journal'] })).toEqual([WS_TAIL])
  })

  it('questions : questions de l’accueil, détail et vue d’ensemble (compteur « À traiter »)', () => {
    expect(invalidated({ kind: 'changed', domains: ['questions'] })).toEqual([
      OVERVIEW,
      WS_DETAIL,
      QUESTIONS,
    ])
  })

  it('missions : missions et vue d’ensemble', () => {
    expect(invalidated({ kind: 'changed', domains: ['missions'] })).toEqual([OVERVIEW, MISSIONS])
  })

  it('plusieurs domaines : chaque filtre une seule fois (vue d’ensemble relue une fois)', () => {
    const filters = invalidationFilters({ kind: 'changed', domains: ['taxonomy', 'contexts'] })
    const overview = filters.filter(
      (filter) => JSON.stringify(filter.queryKey) === JSON.stringify(OVERVIEW),
    )
    expect(overview).toHaveLength(1)
    expect(invalidated({ kind: 'changed', domains: ['taxonomy', 'contexts'] })).toEqual([
      OVERVIEW,
      CONTEXTS,
      DRAFTS,
      TAXONOMY,
    ])
  })

  it('domaine en pause (validation en lot) : ignoré, les autres domaines restent', () => {
    expect(invalidationFilters({ kind: 'changed', domains: ['missions'] }, ['missions'])).toEqual(
      [],
    )
    expect(
      invalidated({ kind: 'changed', domains: ['missions', 'journal'] }, ['missions']),
    ).toEqual([WS_TAIL])
  })

  it('resync : tout sauf la page de journal en cache', () => {
    expect(invalidated({ kind: 'resync' })).toEqual(ALL.filter((key) => key !== WS_JOURNAL))
  })
})
