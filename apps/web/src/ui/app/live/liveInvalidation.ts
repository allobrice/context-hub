import type { InvalidateQueryFilters } from '@tanstack/react-query'

import type { LiveDomain } from '@context-hub/domain/live/events.ts'
import type { LiveEvent } from '../../../application/ports/LiveUpdates.ts'
import { missionKeys } from '../../features/missions/shared/useMissions.ts'
import { workspaceKeys } from '../../features/workspaces/useWorkspaces.ts'
import { queryKeys } from '../queries.ts'

const OVERVIEW: InvalidateQueryFilters = { queryKey: queryKeys.overview }

/**
 * Requêtes à invalider par domaine. Le journal n'invalide que `tail` : la page `journal` en cache
 * n'est jamais rechargée en entier, elle se complète par la lecture `since` du `tail`.
 */
function filtersOf(domain: LiveDomain): readonly InvalidateQueryFilters[] {
  switch (domain) {
    case 'contexts':
      return [{ queryKey: queryKeys.contexts }, OVERVIEW]
    case 'taxonomy':
      return [{ queryKey: ['taxonomy'] }, OVERVIEW]
    case 'workspaces':
      return [
        { queryKey: [...workspaceKeys.all, 'list'] },
        { queryKey: [...workspaceKeys.all, 'detail'] },
        OVERVIEW,
      ]
    case 'journal':
      return [{ queryKey: [...workspaceKeys.all, 'tail'] }]
    case 'missions':
      return [{ queryKey: missionKeys.all }, OVERVIEW]
  }
}

/**
 * Filtres d'invalidation d'un événement temps réel (fonction pure). `resync` relit tout sauf la
 * page `journal` : elle rattrape son retard par le `tail`, jamais par un rechargement complet.
 */
export function invalidationFilters(event: LiveEvent): readonly InvalidateQueryFilters[] {
  if (event.kind === 'resync') {
    return [
      {
        predicate: (query) =>
          !(query.queryKey[0] === workspaceKeys.all[0] && query.queryKey[1] === 'journal'),
      },
    ]
  }
  return event.domains.flatMap(filtersOf)
}
