import { useEffect } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { MissionDetail } from '@mnemo/domain/missions/types.ts'

import {
  validateMissions,
  type BatchValidationResult,
  type MissionToValidate,
} from '../../../../application/missions/validateMissions.ts'
import type {
  CreateMissionCommand,
  MissionListQuery,
  UpdateMissionCommand,
} from '../../../../application/ports/MissionRepository.ts'
import { useServices } from '../../../app/providers/servicesContext.ts'
import { queryKeys } from '../../../app/queries.ts'

/**
 * Requête de file normalisée : tags triés (le serveur exige TOUS les tags, l'ordre ne change pas le
 * résultat). Une même combinaison partage ainsi la même entrée de cache ; l'URL garde l'ordre saisi.
 */
export function normalizeListQuery(query: MissionListQuery): MissionListQuery {
  return { ...query, tags: [...query.tags].sort((a, b) => a.localeCompare(b)) }
}

export const missionKeys = {
  all: ['missions'] as const,
  /** Clé de mutation de la validation en lot : le temps réel suspend `missions` pendant la boucle. */
  validateMany: ['missions', 'validate-many'] as const,
  lists: ['missions', 'list'] as const,
  batches: ['missions', 'batch'] as const,
  details: ['missions', 'detail'] as const,
  list: (query: MissionListQuery) => ['missions', 'list', normalizeListQuery(query)] as const,
  batch: (batchId: string) => ['missions', 'batch', batchId] as const,
  detail: (slug: string) => ['missions', 'detail', slug] as const,
}

/** Changer de filtre garde la file affichée (atténuée) jusqu'à la réponse : ni squelette ni décalage. */
export function useMissionList(query: MissionListQuery) {
  const { missions } = useServices()
  const normalized = normalizeListQuery(query)
  return useQuery({
    queryKey: missionKeys.list(normalized),
    queryFn: () => missions.list(normalized),
    placeholderData: keepPreviousData,
  })
}

/** Bloc « Origine » : seulement quand la file est filtrée sur un lot. */
export function useMissionBatch(batchId: string | null) {
  const { missions } = useServices()
  return useQuery({
    queryKey: missionKeys.batch(batchId ?? ''),
    queryFn: () => missions.batch(batchId ?? ''),
    enabled: batchId !== null,
    // Pas de cache hors affichage : un lot purgé ne doit jamais réapparaître depuis le cache.
    gcTime: 0,
    refetchOnMount: 'always',
  })
}

/**
 * Missions en attente d'un lot, pour la légende du bloc « Origine » : le lot ne compte que les
 * statuts, l'attente est lue sur les missions prêtes du lot (même entrée de cache que le filtre
 * « Prêtes » de ce lot).
 */
export function useBatchWaitingCount(batchId: string) {
  const { missions } = useServices()
  const query = normalizeListQuery({ filter: 'ready', tags: [], repo: null, batchId })
  return useQuery({
    queryKey: missionKeys.list(query),
    queryFn: () => missions.list(query),
    select: (list) => list.items.filter((mission) => mission.waiting).length,
  })
}

/**
 * Missions du lot qui dépendent de `slug`, parmi celles que le lecteur voit : « Rejeter » est refusé
 * tant qu'il y en a une (`has-dependents`). Chargé seulement pour une mission à valider d'un lot.
 */
export function useVisibleDependents(slug: string, batchId: string | null, enabled: boolean) {
  const { missions } = useServices()
  const query = normalizeListQuery({ filter: 'all', tags: [], repo: null, batchId })
  return useQuery({
    queryKey: missionKeys.list(query),
    queryFn: () => missions.list(query),
    enabled: enabled && batchId !== null,
    select: (list) =>
      list.items.filter((mission) => mission.dependsOn.some((prereq) => prereq.slug === slug)),
  })
}

export function useMission(slug: string) {
  const { missions } = useServices()
  return useQuery({ queryKey: missionKeys.detail(slug), queryFn: () => missions.get(slug) })
}

/** Détail de la mission affichée dans l'aperçu de la file ; rien à charger sans sélection. */
export function useMissionPreview(slug: string | null) {
  const { missions } = useServices()
  return useQuery({
    queryKey: missionKeys.detail(slug ?? ''),
    queryFn: () => missions.get(slug ?? ''),
    enabled: slug !== null,
  })
}

/** Précharge le détail de la mission suivante : « Valider et passer à la suivante » l'affiche aussitôt. */
export function usePrefetchMission(slug: string | null) {
  const { missions } = useServices()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (slug === null) return
    queryClient
      .query({ queryKey: missionKeys.detail(slug), queryFn: () => missions.get(slug) })
      .catch(() => undefined)
  }, [slug, missions, queryClient])
}

/**
 * Après une écriture : file, lots et compteur de la sidebar sont rechargés. Le détail renvoyé par
 * l'écriture est mis en cache tel quel, sans être redemandé. Les AUTRES détails sont invalidés : un
 * détail porte l'état de ses prérequis (`dependsOn`, `waiting`), qu'une transition d'une autre
 * mission change (rouvrir ou abandonner un prérequis remet sa dépendante en attente). Seuls les
 * détails affichés sont relus tout de suite, les autres au prochain montage. `fresh` : détails déjà
 * à jour (mis en cache pendant une validation en lot), à ne pas relire non plus.
 */
function useInvalidateMissions() {
  const queryClient = useQueryClient()
  return (detail?: MissionDetail, fresh: readonly string[] = []) => {
    const kept = new Set(fresh)
    if (detail !== undefined) {
      kept.add(detail.mission.slug)
      queryClient.setQueryData(missionKeys.detail(detail.mission.slug), detail)
    }
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: missionKeys.lists }),
      queryClient.invalidateQueries({ queryKey: missionKeys.batches }),
      queryClient.invalidateQueries({
        queryKey: missionKeys.details,
        predicate: (query) => {
          const slug = query.queryKey[2]
          return typeof slug !== 'string' || !kept.has(slug)
        },
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
    ])
  }
}

export function useCreateMission() {
  const { missions } = useServices()
  const invalidate = useInvalidateMissions()
  return useMutation({
    mutationFn: (command: CreateMissionCommand) => missions.create(command),
    onSuccess: (detail) => invalidate(detail),
  })
}

export function useUpdateMission(slug: string) {
  const { missions } = useServices()
  const invalidate = useInvalidateMissions()
  return useMutation({
    mutationFn: (command: UpdateMissionCommand) => missions.update(slug, command),
    onSuccess: (detail) => invalidate(detail),
  })
}

/** Actions de l'en-tête du détail (SPEC §8.4), selon le statut. */
export type MissionAction =
  | { readonly kind: 'validate' }
  | { readonly kind: 'reject'; readonly reason: string | null }
  | { readonly kind: 'release' }
  | { readonly kind: 'drop'; readonly reason: string }
  | { readonly kind: 'reopen' }

/**
 * `updatedAt` : celui de la mission affichée, envoyé avec Valider, Libérer et Abandonner. Si elle a
 * changé entre l'affichage et la confirmation (ex. reprise par une autre session), l'action est
 * refusée (MissionConflictError) au lieu de porter sur un état que l'humain n'a pas vu.
 */
export function useMissionAction(slug: string, updatedAt: string) {
  const { missions } = useServices()
  const queryClient = useQueryClient()
  const invalidate = useInvalidateMissions()
  return useMutation({
    mutationFn: async (action: MissionAction): Promise<MissionDetail | null> => {
      switch (action.kind) {
        case 'validate':
          return missions.validate(slug, updatedAt)
        case 'reject':
          await missions.reject(slug, action.reason)
          return null
        case 'release':
          return missions.release(slug, updatedAt)
        case 'drop':
          return missions.drop(slug, action.reason, updatedAt)
        case 'reopen':
          return missions.reopen(slug)
      }
    },
    onSuccess: (detail) => {
      // Rejet : la mission n'existe plus, son détail n'est pas rechargé (il donnerait un 404).
      if (detail === null) queryClient.removeQueries({ queryKey: missionKeys.detail(slug) })
      return invalidate(detail ?? undefined)
    },
  })
}

/**
 * Validation en lot (SPEC-UX §2) : chaque mission passe par la validation gardée
 * (`expectedUpdatedAt`), une à la fois ; une mission qui a changé depuis son affichage est rendue en
 * conflit, les autres sont validées. Une seule invalidation, à la fin : les événements `missions`
 * reçus pendant la boucle sont ignorés (`useLiveUpdates`), sinon chaque validation relirait la file.
 */
export function useValidateMissions() {
  const { missions } = useServices()
  const invalidate = useInvalidateMissions()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: missionKeys.validateMany,
    mutationFn: (items: readonly MissionToValidate[]) =>
      validateMissions(missions, items, (detail) => {
        queryClient.setQueryData(missionKeys.detail(detail.mission.slug), detail)
      }),
    onSettled: (result) =>
      invalidate(undefined, result === undefined ? [] : freshAfterBatch(result)),
  })
}

/**
 * Purge d'un lot clos : ses missions n'existent plus, les caches de leurs détails sont retirés
 * plutôt que rechargés (un 404 n'a rien à montrer) ; files et sidebar sont rechargées.
 */
export function usePurgeBatch(batchId: string, onPurged: () => void) {
  const { missions } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => missions.purgeBatch(batchId),
    onSuccess: () => {
      // D'abord quitter le lot (filtre ?batch= retiré, bloc Origine démonté). Son cache n'est pas
      // retiré à la main : un observateur monté le relirait (404) trop tôt. `useMissionBatch` a un
      // `gcTime` nul (l'entrée disparaît une fois le bloc démonté) et relit à chaque montage : un retour
      // sur ?batch= ne s'appuie jamais sur le lot purgé.
      onPurged()
      queryClient.removeQueries({ queryKey: missionKeys.details })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: missionKeys.lists }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
    },
  })
}

/**
 * Détails mis en cache pendant un lot qui sont encore à jour à la fin : ceux dont aucun prérequis
 * n'a été validé dans le même lot (un prérequis validé après eux changerait leur `dependsOn`).
 */
export function freshAfterBatch(result: BatchValidationResult): string[] {
  const validated = new Set(result.validated.map((detail) => detail.mission.slug))
  return result.validated
    .filter((detail) => !detail.mission.dependsOn.some(({ slug }) => validated.has(slug)))
    .map((detail) => detail.mission.slug)
}
