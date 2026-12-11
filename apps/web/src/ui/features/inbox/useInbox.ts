import { useQuery } from '@tanstack/react-query'

import type { MissionListQuery } from '../../../application/ports/MissionRepository.ts'

import { useServices } from '../../app/providers/servicesContext.ts'
import { queryKeys } from '../../app/queries.ts'
import { workspaceKeys } from '../workspaces/useWorkspaces.ts'

/**
 * Clés des sections de l'accueil (chacune charge et échoue seule). Les missions à valider passent
 * par la file des missions (`missionKeys`). Les brouillons sont sous `contexts` : toute écriture
 * d'un contexte et le domaine temps réel `contexts` les relisent. Les questions : voir
 * `workspaceKeys.questions` (journal, workspaces, publication d'une réponse).
 */
export const inboxKeys = {
  questions: workspaceKeys.questions,
  drafts: [...queryKeys.contexts, 'drafts', 'mine'] as const,
}

/** File « À valider » : la section de l'accueil, et les compteurs prêtes / en cours de sa colonne. */
export const TO_VALIDATE_QUERY = {
  filter: 'to_validate',
  tags: [],
  repo: null,
  batchId: null,
} as const satisfies MissionListQuery

/** Questions sans réponse de mes workspaces ouverts, la plus ancienne d'abord. */
export function useOpenQuestions() {
  const { workspaces } = useServices()
  return useQuery({ queryKey: inboxKeys.questions, queryFn: () => workspaces.openQuestions() })
}

/** Mes brouillons (jamais publiés, ou révisions en cours), le plus récent d'abord. */
export function useMyDrafts() {
  const { contexts } = useServices()
  return useQuery({ queryKey: inboxKeys.drafts, queryFn: () => contexts.myDrafts() })
}
