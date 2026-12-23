import type {
  MissionBatch,
  MissionDetail,
  MissionList,
  MissionQueueFilter,
  Priority,
} from '@mnemo/domain/missions/types.ts'

/** Filtres de la file (dans l'URL : `?filter=&tags=&repo=&batch=`). */
export interface MissionListQuery {
  readonly filter: MissionQueueFilter
  /** La mission doit porter TOUS ces tags. */
  readonly tags: readonly string[]
  readonly repo: string | null
  readonly batchId: string | null
}

/** Portée d'une nouvelle mission : `personal` est toujours attribuée à son auteur. */
export type MissionScopeInput =
  | { readonly kind: 'personal' }
  | { readonly kind: 'team'; readonly team: string }
  | { readonly kind: 'project'; readonly repo: string }

/** Création par un humain (« Nouvelle mission ») : prête directement. */
export interface CreateMissionCommand {
  readonly title: string
  readonly summary: string
  readonly prompt: string
  readonly priority: Priority
  readonly tags: readonly string[]
  readonly scope: MissionScopeInput
  readonly origin: { readonly label: string; readonly batchId: string | null }
  readonly codeRef: {
    readonly repo: string
    readonly commit: string
    readonly files: readonly string[]
  }
  readonly linkedContextIds: readonly string[]
  /**
   * Prérequis : slugs de missions existantes du même lot (`origin.batchId`) et de la même portée
   * (`MissionRuleError` sinon). La mission est « en attente » tant que l'un n'est pas terminé.
   */
  readonly dependsOn: readonly string[]
  /**
   * Workspace de la feature (slug) : son journal suit le cycle de vie de la mission. Interdit en
   * portée personnelle ; `WorkspaceNotFoundError`, `WorkspaceForbiddenError`, `WorkspaceClosedError`.
   */
  readonly workspace: string | null
}

/** « Modifier » une mission à valider ou prête ; refusé si elle a changé depuis `expectedUpdatedAt`. */
export interface UpdateMissionCommand {
  readonly title: string
  readonly summary: string
  readonly prompt: string
  readonly priority: Priority
  readonly tags: readonly string[]
  /**
   * Lot, null pour l'en sortir. Changement refusé (`MissionRuleError`, `batch-locked`) si la mission a
   * des prérequis ou des dépendantes.
   */
  readonly batchId: string | null
  readonly expectedUpdatedAt: string
}

/**
 * Missions (SPEC §8). Erreurs : `MissionNotFoundError` (`MissionBatchNotFoundError` pour un lot),
 * `MissionTransitionError` (action refusée par le cycle de vie), `MissionConflictError` (modifiée
 * entre-temps), `MissionRuleError` (gabarit, scan, contexte lié non publié ou hors de portée).
 */
export interface MissionRepository {
  list(query: MissionListQuery): Promise<MissionList>
  /** Bloc « Origine » de la file filtrée par lot. */
  batch(batchId: string): Promise<MissionBatch>
  get(slug: string): Promise<MissionDetail>
  create(command: CreateMissionCommand): Promise<MissionDetail>
  update(slug: string, command: UpdateMissionCommand): Promise<MissionDetail>
  /**
   * `expectedUpdatedAt` (facultatif) : `updatedAt` de la mission affichée ; MissionConflictError si
   * elle a changé depuis (ex. reprise par une autre session avant la confirmation).
   */
  validate(slug: string, expectedUpdatedAt?: string): Promise<MissionDetail>
  /**
   * Rejet d'une mission à valider : elle est supprimée. Refusé (`has-dependents`) tant qu'une
   * mission en dépend.
   */
  reject(slug: string, reason: string | null): Promise<void>
  /**
   * Purge d'un lot clos : ses missions visibles sont supprimées (l'historique reste) ; renvoie leur
   * nombre. Refusé (`batch-not-closed`, MissionTransitionError) tant qu'une mission est à valider,
   * prête ou en cours ; MissionBatchNotFoundError si le lot n'a aucune mission visible.
   */
  purgeBatch(batchId: string): Promise<number>
  /** Libération forcée d'une mission en cours : elle redevient prête. */
  release(slug: string, expectedUpdatedAt?: string): Promise<MissionDetail>
  drop(slug: string, reason: string, expectedUpdatedAt?: string): Promise<MissionDetail>
  reopen(slug: string): Promise<MissionDetail>
}
