import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useNavigate } from 'react-router'

import type {
  CreateWorkspaceCommand,
  UpdateWorkspaceCommand,
  NewEntryCommand,
  WorkspaceListFilter,
} from '../../../application/ports/WorkspaceRepository.ts'
import type { WorkspaceDetail } from '@mnemo/domain/workspaces/types.ts'
import { paths } from '../../app/paths.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { useLiveConnected } from '../../app/live/useLiveUpdates.ts'
import { queryKeys } from '../../app/queries.ts'
import {
  changesQuestions,
  EMPTY_JOURNAL,
  JOURNAL_PAGE_SIZE,
  mergeEntries,
  nextSeqOf,
  oldestSeqOf,
  type JournalState,
} from './journal.ts'

/** Repli du journal (SPEC §7.4) quand le flux SSE est coupé : toutes les 3 s, onglet visible. */
export const DEFAULT_POLL_MS = 3_000
/** Participants et claims changent sans entrée (heartbeat) : rafraîchis plus rarement. */
const DETAIL_REFRESH_MS = 30_000
/** Borne haute de la première page (`before`) : les entrées les plus récentes. */
const LATEST = 2 ** 31 - 1
const DEFAULT_TAIL_LIMIT = 100
/** Pages `since` lues au plus par passage : rattrape un écart de 1 000 entrées sans boucle infinie. */
const DEFAULT_TAIL_MAX_PAGES = 10

export const workspaceKeys = {
  all: ['workspaces'] as const,
  list: (filter: WorkspaceListFilter) => ['workspaces', 'list', filter] as const,
  detail: (slug: string) => ['workspaces', 'detail', slug] as const,
  journal: (slug: string) => ['workspaces', 'journal', slug] as const,
  tail: (slug: string) => ['workspaces', 'tail', slug] as const,
  /** Questions ouvertes de tous mes workspaces (accueil « À traiter »). */
  questions: ['workspaces', 'questions'] as const,
}

export function useWorkspaceList(filter: WorkspaceListFilter) {
  const { workspaces } = useServices()
  return useQuery({
    queryKey: workspaceKeys.list(filter),
    queryFn: () => workspaces.list(filter),
  })
}

export function useWorkspace(slug: string) {
  const { workspaces } = useServices()
  return useQuery({
    queryKey: workspaceKeys.detail(slug),
    queryFn: () => workspaces.get(slug),
    refetchInterval: (query) =>
      query.state.data?.workspace.status === 'open' ? DETAIL_REFRESH_MS : false,
  })
}

/**
 * Journal d'un workspace : une première page (les entrées les plus récentes), jamais rechargée en
 * entier ; puis une lecture `since=<prochain seq>` qui FUSIONNE les nouvelles entrées dans le cache.
 * Flux SSE ouvert, elle part sur l'événement `journal` ; flux coupé, elle devient un polling de
 * repli, suspendu quand l'onglet est masqué (`refetchIntervalInBackground: false`).
 */
export function useJournal(slug: string, live: boolean) {
  const { workspaces, config } = useServices()
  const queryClient = useQueryClient()
  const journalKey = workspaceKeys.journal(slug)
  const connected = useLiveConnected()
  const tailLimit = config.journalPageSize ?? DEFAULT_TAIL_LIMIT
  const tailMaxPages = config.journalMaxPages ?? DEFAULT_TAIL_MAX_PAGES

  const journal = useQuery({
    queryKey: journalKey,
    queryFn: async (): Promise<JournalState> => {
      const page = await workspaces.readEntries(slug, { before: LATEST, limit: JOURNAL_PAGE_SIZE })
      return mergeEntries({ ...EMPTY_JOURNAL, hasOlder: page.hasMore }, page.entries)
    },
    staleTime: Infinity,
  })

  const tail = useQuery({
    queryKey: workspaceKeys.tail(slug),
    queryFn: async () => {
      const current = queryClient.getQueryData<JournalState>(journalKey) ?? EMPTY_JOURNAL
      let since = nextSeqOf(current)
      let received = false
      let questionsChanged = false
      let capped = false
      // Pages croissantes : après un écart (resync, reconnexion), on lit jusqu'à la dernière, sinon
      // les plus récentes manqueraient tant que le flux est ouvert (pas de polling pour les rattraper).
      for (let read = 0; read < tailMaxPages; read += 1) {
        const page = await workspaces.readEntries(slug, { since, limit: tailLimit })
        if (page.entries.length > 0) {
          received = true
          questionsChanged ||= page.entries.some(changesQuestions)
          queryClient.setQueryData<JournalState>(journalKey, (state) =>
            mergeEntries(state ?? EMPTY_JOURNAL, page.entries),
          )
        }
        if (!page.hasMore || page.nextSeq <= since) break
        since = page.nextSeq
        capped = read === tailMaxPages - 1
      }
      if (received && (!connected || questionsChanged)) {
        // Une nouvelle entrée peut venir d'un claim, d'une libération ou d'une fermeture. Flux
        // ouvert, ces cas émettent aussi `workspaces`, qui invalide déjà le détail : le refaire
        // annulerait la relecture en cours pour en lancer une seconde. Une question ou une
        // réponse n'émet que `journal`, mais change les questions ouvertes du détail.
        await queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(slug) })
      }
      if (capped) {
        // Plafond atteint avec des entrées restantes : sans polling (flux ouvert), elles
        // attendraient le prochain événement. Chaque passage a avancé d'au moins une page, donc la
        // relance se termine ; elle part après la fin de cette lecture, qu'elle annulerait sinon.
        setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: workspaceKeys.tail(slug) })
        }, 0)
      }
      return Date.now()
    },
    enabled: live && journal.isSuccess,
    refetchInterval: connected ? false : (config.workspacePollMs ?? DEFAULT_POLL_MS),
    refetchIntervalInBackground: false,
    staleTime: 0,
    // Chaque passage renouvelle `data` et `dataUpdatedAt`. Les lire ici re-rendait TOUTE la page à
    // chaque polling (mesuré : 13 rendus en 400 ms à 30 ms d'intervalle, contre 1). La page ne suit
    // que l'échec ; l'heure est lue par `useLastSync` dans l'indicateur, qui se re-rend seul.
    notifyOnChangeProps: ['isError'],
  })

  const loadOlder = useMutation({
    mutationFn: async () => {
      const current = queryClient.getQueryData<JournalState>(journalKey) ?? EMPTY_JOURNAL
      const oldest = oldestSeqOf(current)
      if (oldest === null) return
      const page = await workspaces.readEntries(slug, { before: oldest, limit: JOURNAL_PAGE_SIZE })
      queryClient.setQueryData<JournalState>(journalKey, (state) => ({
        ...mergeEntries(state ?? EMPTY_JOURNAL, page.entries),
        hasOlder: page.hasMore,
      }))
    },
  })

  return { journal, syncFailed: tail.isError, loadOlder }
}

/**
 * Horodatage (ms) de la dernière synchronisation réussie du journal, lu dans le cache sans
 * abonnement : à appeler depuis un composant qui se re-rend déjà de lui-même (indicateur « En direct »).
 */
export function useLastSync(slug: string): number {
  const queryClient = useQueryClient()
  // `dataUpdatedAt` vaut 0 tant que la requête n'a jamais abouti.
  const tail = queryClient.getQueryState(workspaceKeys.tail(slug))?.dataUpdatedAt ?? 0
  const journal = queryClient.getQueryState(workspaceKeys.journal(slug))?.dataUpdatedAt ?? 0
  return Math.max(tail, journal)
}

export function usePostEntry(slug: string) {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (entry: NewEntryCommand) => workspaces.postEntry(slug, entry),
    onSuccess: async (entry) => {
      queryClient.setQueryData<JournalState>(workspaceKeys.journal(slug), (state) =>
        mergeEntries(state ?? EMPTY_JOURNAL, [entry]),
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(slug) }),
        // Réponse ou question : compteurs « À traiter » de la navigation.
        entry.replyTo !== null || entry.kind === 'question'
          ? queryClient.invalidateQueries({ queryKey: queryKeys.overview })
          : undefined,
        entry.replyTo !== null || entry.kind === 'question'
          ? queryClient.invalidateQueries({ queryKey: workspaceKeys.questions })
          : undefined,
      ])
    },
  })
}

/** Après une écriture qui crée une entrée système côté serveur : détail et fin du journal. */
async function refreshAfterWrite(queryClient: ReturnType<typeof useQueryClient>, slug: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(slug) }),
    queryClient.invalidateQueries({ queryKey: workspaceKeys.tail(slug) }),
    queryClient.invalidateQueries({ queryKey: ['workspaces', 'list'] }),
    // Fermer un workspace retire ses questions de l'accueil.
    queryClient.invalidateQueries({ queryKey: workspaceKeys.questions }),
  ])
}

export function useForceRelease(slug: string) {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (claimId: string) => workspaces.forceReleaseClaim(slug, claimId),
    onSuccess: () => refreshAfterWrite(queryClient, slug),
  })
}

export function useCloseWorkspace(slug: string) {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => workspaces.close(slug),
    onSuccess: async (detail: WorkspaceDetail) => {
      queryClient.setQueryData(workspaceKeys.detail(slug), detail)
      await Promise.all([
        refreshAfterWrite(queryClient, slug),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
    },
  })
}

/**
 * Suppression d'un workspace fermé : ses caches (détail, journal) sont retirés plutôt que rechargés
 * (un 404 n'a rien à montrer), puis retour à la liste ; listes, sidebar et missions (rattachement
 * levé) sont rechargées.
 */
export function useDeleteWorkspace(slug: string) {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: () => workspaces.delete(slug),
    onSuccess: async () => {
      // Avant la navigation : la page du workspace ne doit pas relire un détail disparu.
      await navigate(paths.workspaces('closed'))
      queryClient.removeQueries({ queryKey: workspaceKeys.detail(slug) })
      queryClient.removeQueries({ queryKey: workspaceKeys.journal(slug) })
      queryClient.removeQueries({ queryKey: workspaceKeys.tail(slug) })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['workspaces', 'list'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
        // Les missions closes sont détachées : leur rattachement affiché change.
        queryClient.invalidateQueries({ queryKey: ['missions'] }),
      ])
    },
  })
}

export function useCreateWorkspace() {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (command: CreateWorkspaceCommand) => workspaces.create(command),
    onSuccess: async (detail) => {
      queryClient.setQueryData(workspaceKeys.detail(detail.workspace.slug), detail)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['workspaces', 'list'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
    },
  })
}

/** Réglage du webhook Teams (`null` : retiré) : le détail renvoyé remplace le cache. */
export function useUpdateWorkspaceSettings(slug: string) {
  const { workspaces } = useServices()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (command: UpdateWorkspaceCommand) => workspaces.updateSettings(slug, command),
    onSuccess: async (detail: WorkspaceDetail) => {
      queryClient.setQueryData(workspaceKeys.detail(slug), detail)
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.tail(slug) })
    },
  })
}

/** « Envoyer un test » : rien à relire, le résultat s'affiche dans le panneau. */
export function useSendTestNotification(slug: string) {
  const { workspaces } = useServices()
  return useMutation({ mutationFn: () => workspaces.sendTestNotification(slug) })
}
