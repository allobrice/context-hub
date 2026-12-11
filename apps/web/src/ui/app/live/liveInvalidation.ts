import type { InvalidateQueryFilters } from '@tanstack/react-query'

import type { LiveDomain } from '@mnemo/domain/live/events.ts'
import type { LiveEvent } from '../../../application/ports/LiveUpdates.ts'
import { missionKeys } from '../../features/missions/shared/useMissions.ts'
import { workspaceKeys } from '../../features/workspaces/useWorkspaces.ts'
import { queryKeys } from '../queries.ts'

const OVERVIEW: InvalidateQueryFilters = { queryKey: queryKeys.overview }

/**
 * Requêtes à invalider par domaine. Le journal invalide `tail` (et la vue d'ensemble), jamais la
 * page `journal` en cache : elle n'est jamais rechargée en entier, elle se complète par la lecture
 * `since` du `tail`.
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
        // Accueil : un workspace fermé ou rejoint change les questions ouvertes.
        { queryKey: workspaceKeys.questions },
        OVERVIEW,
      ]
    case 'journal':
      // Vue d'ensemble : une question posée ou résolue change le compteur « À traiter ».
      return [
        { queryKey: [...workspaceKeys.all, 'tail'] },
        { queryKey: workspaceKeys.questions },
        OVERVIEW,
      ]
    case 'missions':
      return [{ queryKey: missionKeys.all }, OVERVIEW]
  }
}

/**
 * Filtres d'invalidation d'un événement temps réel (fonction pure). `resync` relit tout sauf la
 * page `journal` : elle rattrape son retard par le `tail`, jamais par un rechargement complet.
 * Chaque filtre n'y figure qu'une fois, même si plusieurs domaines le partagent.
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
  // Un filtre partagé (`OVERVIEW`) n'apparaît qu'une fois : invalider deux fois la même requête
  // annulerait la première relecture pour en lancer une seconde (écritures de taxonomie :
  // `['taxonomy', 'contexts']`). Les filtres sont dédoublonnés par identité.
  return [...new Set([...new Set(event.domains)].flatMap(filtersOf))]
}
