import type {
  AuthoredEntryKind,
  EntryPage,
  OpenQuestionList,
  WorkspaceDetail,
  WorkspaceEntry,
  WorkspaceList,
  WorkspaceStatus,
} from '@mnemo/domain/workspaces/types.ts'

/** Filtre de la liste (dans l'URL : `?status=open|closed|all`). */
export type WorkspaceListFilter = WorkspaceStatus | 'all'

export interface CreateWorkspaceCommand {
  readonly title: string
  readonly slug: string
  readonly goal: string
  readonly repos: readonly string[]
  readonly linkedContextIds: readonly string[]
}

export interface NewEntryCommand {
  readonly kind: AuthoredEntryKind
  readonly body: string
  readonly replyTo?: number | null | undefined
}

/** Lecture du journal : vers l'avant depuis `since` (polling), ou vers le passé avant `before`. */
export type EntryQuery =
  | { readonly since: number; readonly limit: number }
  | { readonly before: number; readonly limit: number }

/**
 * Workspaces (SPEC §7). Erreurs : `WorkspaceNotFoundError`, `WorkspaceForbiddenError` (non membre),
 * `WorkspaceClosedError` (écriture dans un workspace fermé), `WorkspaceRuleError`.
 */
export interface WorkspaceRepository {
  list(filter: WorkspaceListFilter): Promise<WorkspaceList>
  get(slug: string): Promise<WorkspaceDetail>
  create(command: CreateWorkspaceCommand): Promise<WorkspaceDetail>
  close(slug: string): Promise<WorkspaceDetail>
  /**
   * Supprime un workspace fermé (journal, membres, contextes liés) ; ses missions closes sont
   * détachées. `WorkspaceRuleError` : `workspace-open`, ou `workspace-has-live-missions` tant qu'une
   * mission à valider, prête ou en cours y est rattachée.
   */
  delete(slug: string): Promise<void>
  readEntries(slug: string, query: EntryQuery): Promise<EntryPage>
  /**
   * Entrée humaine, publiée comme `<utilisateur> · ui` ; le serveur la scanne. `replyTo` : `seq`
   * d'une question du même workspace, pour une note ou une décision (sinon `WorkspaceRuleError`
   * `reply-not-allowed`, `reply-not-a-question` ou `unknown-entry`).
   */
  postEntry(slug: string, entry: NewEntryCommand): Promise<WorkspaceEntry>
  /**
   * Questions sans réponse des workspaces ouverts dont l'utilisateur est membre, la plus ancienne
   * d'abord (accueil « À traiter ») : `OPEN_QUESTION_LIMIT` au plus, et le total.
   */
  openQuestions(): Promise<OpenQuestionList>
  /** Libération forcée par un humain : une entrée système prévient la session détentrice. */
  forceReleaseClaim(slug: string, claimId: string): Promise<void>
}
