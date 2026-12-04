import type { Context, ContextStatus, ScopeKind } from '../context/types.ts'
import { currentVersion } from '../context/types.ts'
import { UNCATEGORIZED_COLLECTION_ID } from '../taxonomy/types.ts'

export const PAGE_SIZE = 25

export const LIBRARY_SORTS = ['updated-desc', 'updated-asc', 'title-asc', 'title-desc'] as const
export type LibrarySort = (typeof LIBRARY_SORTS)[number]

/**
 * Filtre de statut de la Bibliothèque : un statut, `active` (publiés et brouillons : le défaut,
 * les archivés sont masqués) ou `all` (explicitement tous).
 */
export const LIBRARY_STATUS_FILTERS = ['active', 'published', 'draft', 'archived', 'all'] as const
export type LibraryStatusFilter = (typeof LIBRARY_STATUS_FILTERS)[number]

/** Statuts couverts par un filtre. */
export function statusesFor(filter: LibraryStatusFilter): readonly ContextStatus[] {
  switch (filter) {
    case 'active':
      return ['published', 'draft']
    case 'all':
      return ['published', 'draft', 'archived']
    case 'published':
    case 'draft':
    case 'archived':
      return [filter]
  }
}

export interface LibraryFilters {
  readonly query: string
  /** Tous les tags demandés doivent être présents (ET). */
  readonly tags: readonly string[]
  /** null = toutes ; UNCATEGORIZED_COLLECTION_ID = « Sans collection ». */
  readonly collectionId: string | null
  readonly scope: ScopeKind | null
  /** `active` par défaut : les archivés sont masqués. */
  readonly status: LibraryStatusFilter
}

export interface LibraryCriteria extends LibraryFilters {
  readonly sort: LibrarySort
  /** Numéro de page, à partir de 1. */
  readonly page: number
}

export const DEFAULT_LIBRARY_CRITERIA: LibraryCriteria = {
  query: '',
  tags: [],
  collectionId: null,
  scope: null,
  status: 'active',
  sort: 'updated-desc',
  page: 1,
}

export interface Page<T> {
  readonly items: readonly T[]
  readonly total: number
  readonly page: number
  readonly pageCount: number
  /** Index (base 1) du premier et du dernier élément affichés, 0 si vide. */
  readonly from: number
  readonly to: number
}

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** Termes d'une recherche, sans casse ni accents (« Conventions  Nuxt » → ["conventions", "nuxt"]). */
export function queryTerms(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean)
}

/** Clé de tri d'un titre pour un stockage : sans casse ni accents (« Écrire » se range avec « ecrire »). */
export function titleSortKey(title: string): string {
  return fold(title).trim()
}

/** Recherche plein texte : titre, description, tags et contenu (insensible à la casse et aux accents). */
export function matchesQuery(context: Context, query: string): boolean {
  const terms = queryTerms(query)
  if (terms.length === 0) return true
  const haystack = fold(
    [
      context.title,
      context.description,
      context.slug,
      ...context.tags,
      currentVersion(context)?.content ?? '',
    ].join('\n'),
  )
  return terms.every((term) => haystack.includes(term))
}

/** Nombre de filtres actifs (hors recherche), pour « Retirer les filtres (n) ». */
export function activeFilterCount(filters: LibraryFilters): number {
  return (
    filters.tags.length +
    (filters.collectionId === null ? 0 : 1) +
    (filters.scope === null ? 0 : 1) +
    (filters.status === DEFAULT_LIBRARY_CRITERIA.status ? 0 : 1)
  )
}

export function filterContexts(contexts: readonly Context[], filters: LibraryFilters): Context[] {
  return contexts.filter((context) => {
    if (!statusesFor(filters.status).includes(context.status)) return false
    if (filters.scope !== null && context.scope.kind !== filters.scope) return false
    if (filters.collectionId !== null) {
      const effective = context.collectionId ?? UNCATEGORIZED_COLLECTION_ID
      if (effective !== filters.collectionId) return false
    }
    if (!filters.tags.every((tag) => context.tags.includes(tag))) return false
    return matchesQuery(context, filters.query)
  })
}

const titleCollator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true })

export function sortContexts(contexts: readonly Context[], sort: LibrarySort): Context[] {
  const sorted = [...contexts]
  switch (sort) {
    case 'updated-desc':
      return sorted.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    case 'updated-asc':
      return sorted.sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    case 'title-asc':
      return sorted.sort((a, b) => titleCollator.compare(a.title, b.title))
    case 'title-desc':
      return sorted.sort((a, b) => titleCollator.compare(b.title, a.title))
  }
}

/** Fenêtre d'une page dans une liste de `total` éléments. */
export interface PageWindow {
  /** Page effective : une page hors bornes est ramenée à la dernière page valide. */
  readonly page: number
  readonly pageCount: number
  /** Index (base 0) du premier élément de la page. */
  readonly offset: number
  readonly pageSize: number
}

/** Calcule la page effective (pour paginer côté stockage, par LIMIT / OFFSET). */
export function pageWindow(total: number, page: number, pageSize: number = PAGE_SIZE): PageWindow {
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const safePage = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount)
  return { page: safePage, pageCount, offset: (safePage - 1) * pageSize, pageSize }
}

/** Assemble une page à partir des éléments déjà découpés selon `window`. */
export function toPage<T>(items: readonly T[], total: number, window: PageWindow): Page<T> {
  return {
    items,
    total,
    page: window.page,
    pageCount: window.pageCount,
    from: total === 0 ? 0 : window.offset + 1,
    to: window.offset + items.length,
  }
}

/** Découpe en pages ; une page hors bornes est ramenée à la dernière page valide. */
export function paginate<T>(
  items: readonly T[],
  page: number,
  pageSize: number = PAGE_SIZE,
): Page<T> {
  const window = pageWindow(items.length, page, pageSize)
  return toPage(items.slice(window.offset, window.offset + pageSize), items.length, window)
}

export type StatusCounts = Readonly<Record<ContextStatus, number>> & { readonly total: number }

/** Compteurs d'en-tête : « 42 contextes · 31 publiés · 8 brouillons · 3 archivés ». */
export function countByStatus(contexts: readonly Context[]): StatusCounts {
  const counts = { published: 0, draft: 0, archived: 0 }
  for (const { status } of contexts) counts[status] += 1
  return { ...counts, total: contexts.length }
}

/** Compte les éléments par clé (collections, portées… pour la sidebar). */
export function countBy<T, K extends string>(
  items: readonly T[],
  keyOf: (item: T) => K,
): ReadonlyMap<K, number> {
  const counts = new Map<K, number>()
  for (const item of items) {
    const key = keyOf(item)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}
