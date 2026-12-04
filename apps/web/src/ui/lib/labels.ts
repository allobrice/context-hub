import type { ContextStatus, ScopeKind } from '@context-hub/domain/context/types.ts'
import type { LibraryStatusFilter } from '@context-hub/domain/library/criteria.ts'

export const STATUS_LABELS: Readonly<Record<ContextStatus, string>> = {
  published: 'Publié',
  draft: 'Brouillon',
  archived: 'Archivé',
}

/** Filtre de statut de la Bibliothèque : « Actifs » (défaut) = publiés et brouillons. */
export const LIBRARY_STATUS_LABELS: Readonly<Record<LibraryStatusFilter, string>> = {
  active: 'Actifs',
  published: STATUS_LABELS.published,
  draft: STATUS_LABELS.draft,
  archived: STATUS_LABELS.archived,
  all: 'Tous',
}

export const SCOPE_LABELS: Readonly<Record<ScopeKind, string>> = {
  personal: 'Personnel',
  project: 'Projet',
  team: 'Équipe',
}
