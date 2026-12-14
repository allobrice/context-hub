import {
  MISSION_QUEUE_FILTERS,
  type MissionBatchFacet,
  type MissionFilterCounts,
  type MissionQueueFilter,
} from '@mnemo/domain/missions/types.ts'

import type { MissionListQuery } from '../../../../application/ports/MissionRepository.ts'

/**
 * Filtres de la file des missions sérialisés dans l'URL (SPEC §8.4) :
 * `?filter=&tags=&repo=&batch=`, plus la mission affichée (`?mission=`, SPEC-UX §2). Les valeurs
 * par défaut sont omises, les paramètres inconnus (ex. `mock`) conservés. Le filtre par défaut
 * (`todo`) signifie « onglet choisi d'après les compteurs » (`resolveFilter`).
 */
export const DEFAULT_MISSION_QUERY: MissionListQuery = {
  filter: 'todo',
  tags: [],
  repo: null,
  batchId: null,
}

const KEYS = {
  filter: 'filter',
  tags: 'tags',
  repo: 'repo',
  batchId: 'batch',
} as const satisfies Record<keyof MissionListQuery, string>

/**
 * Alias `?status=` décrit par SPEC §1 (`active|draft|ready|archived|all`) : le code, l'API et le
 * plugin utilisent `?filter=`. Lu seulement, jamais écrit ; `filter` reste prioritaire.
 */
const STATUS_PARAM = 'status'
const STATUS_ALIASES: ReadonlyMap<string, MissionQueueFilter> = new Map([
  ['active', 'todo'],
  ['draft', 'to_validate'],
  ['ready', 'ready'],
  ['archived', 'archived'],
  ['all', 'all'],
])

function parseFilter(filter: string | null, status: string | null): MissionQueueFilter {
  return (
    MISSION_QUEUE_FILTERS.find((candidate) => candidate === filter) ??
    (status === null ? undefined : STATUS_ALIASES.get(status)) ??
    DEFAULT_MISSION_QUERY.filter
  )
}

function nonEmpty(value: string | null): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

function parseTags(value: string | null): string[] {
  const tags = (value ?? '').split(',').map((tag) => tag.trim())
  return [...new Set(tags.filter((tag) => tag !== ''))]
}

export function parseMissionParams(params: URLSearchParams): MissionListQuery {
  return {
    filter: parseFilter(params.get(KEYS.filter), params.get(STATUS_PARAM)),
    tags: parseTags(params.get(KEYS.tags)),
    repo: nonEmpty(params.get(KEYS.repo)),
    batchId: nonEmpty(params.get(KEYS.batchId)),
  }
}

/** Écrit la requête dans une copie de `base` : valeurs par défaut omises, paramètres étrangers conservés. */
export function writeMissionParams(
  query: MissionListQuery,
  base: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const params = new URLSearchParams(base)
  // L'alias de la SPEC ne survit pas à une modification : `filter` seul décrit le filtre choisi.
  params.delete(STATUS_PARAM)
  const entries: readonly (readonly [string, string | null])[] = [
    [KEYS.filter, query.filter === DEFAULT_MISSION_QUERY.filter ? null : query.filter],
    [KEYS.tags, query.tags.length > 0 ? query.tags.join(',') : null],
    [KEYS.repo, query.repo],
    [KEYS.batchId, query.batchId],
  ]
  for (const [name, value] of entries) {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  return params
}

// ── Onglets et mission sélectionnée (SPEC-UX §2) ────────────────────────────────

/**
 * Onglets de la file, dans l'ordre affiché. `todo` (missions actives) n'a plus d'onglet : sans filtre
 * dans l'URL, l'onglet est choisi d'après les compteurs (`resolveFilter`).
 */
export const MISSION_TABS = [
  'to_validate',
  'ready',
  'in_progress',
  'archived',
  'all',
] as const satisfies readonly MissionQueueFilter[]

/**
 * Filtre effectivement listé. Sans onglet choisi (`todo`) : À valider tant qu'il y a quelque chose
 * à valider (ou que les compteurs ne sont pas encore connus), Prêtes sinon.
 */
export function resolveFilter(
  filter: MissionQueueFilter,
  counts: Pick<MissionFilterCounts, 'to_validate'> | undefined,
): MissionQueueFilter {
  if (filter !== 'todo') return filter
  return counts?.to_validate === 0 ? 'ready' : 'to_validate'
}

const SELECTED_PARAM = 'mission'

/** Mission affichée dans l'aperçu (`?mission=<slug>`), ou null. */
export function parseSelectedMission(params: URLSearchParams): string | null {
  return nonEmpty(params.get(SELECTED_PARAM))
}

/** Copie de `base` avec la mission affichée (null : paramètre retiré), autres paramètres conservés. */
export function writeSelectedMission(base: URLSearchParams, slug: string | null): URLSearchParams {
  const params = new URLSearchParams(base)
  if (slug === null) params.delete(SELECTED_PARAM)
  else params.set(SELECTED_PARAM, slug)
  return params
}

/** Bascule un tag dans le filtre (ajout ou retrait). */
export function toggleTag(tags: readonly string[], tag: string): string[] {
  return tags.includes(tag) ? tags.filter((current) => current !== tag) : [...tags, tag]
}

/**
 * Commande du rappel de l'en-tête : prend la prochaine mission portant les tags filtrés, ou la
 * prochaine mission tout court sans filtre de tags (`argument-hint: [tag…]` du plugin).
 */
export function nextCommand(tags: readonly string[]): string {
  return ['/mnemo:next', ...tags].join(' ')
}

/**
 * Valeurs proposées par un menu de filtre (tags, repo) : les facettes de la file (toutes les missions
 * visibles du lot), plus celles déjà sélectionnées pour pouvoir les retirer. Triées, sans doublon.
 */
export function facetValues(shown: Iterable<string>, selected: Iterable<string>): string[] {
  return [...new Set([...shown, ...selected])].sort((a, b) => a.localeCompare(b, 'fr'))
}

/** Valeur d'un menu de filtre : `label` affiché, `meta` en secondaire (ex. identifiant). */
export interface FacetOption {
  readonly value: string
  readonly label: string
  readonly meta?: string
}

/** Texte complet d'une option : « libellé · identifiant » quand l'identifiant est montré. */
export function facetOptionText(option: FacetOption): string {
  return option.meta === undefined ? option.label : `${option.label} · ${option.meta}`
}

/** Options d'un menu dont la valeur est aussi le libellé (tags, repo). */
export function valueOptions(values: readonly string[]): FacetOption[] {
  return values.map((value) => ({ value, label: value }))
}

/**
 * Options du menu Lot : les lots de la file dans l'ordre servi (activité la plus récente), plus le
 * lot choisi s'il n'y figure pas (lien vers un lot invisible ou facettes pas encore chargées), nommé
 * par son identifiant. L'identifiant est montré en secondaire quand plusieurs lots partagent un
 * libellé.
 */
export function toBatchOptions(
  batches: readonly MissionBatchFacet[],
  selected: string | null,
): FacetOption[] {
  const all =
    selected === null || batches.some(({ batchId }) => batchId === selected)
      ? batches
      : [...batches, { batchId: selected, label: selected }]
  const labelCounts = new Map<string, number>()
  for (const { label } of all) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  return all.map(({ batchId, label }) =>
    (labelCounts.get(label) ?? 0) > 1 && label !== batchId
      ? { value: batchId, label, meta: batchId }
      : { value: batchId, label },
  )
}
