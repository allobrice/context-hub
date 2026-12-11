import type { ScopeKind } from '@mnemo/domain/context/types.ts'
import type { Collection } from '@mnemo/domain/taxonomy/types.ts'

export type McpServerStatus = 'online' | 'offline'

/** Données de navigation (sidebar) : légères, indépendantes de l'écran affiché. */
export interface WorkspaceOverview {
  readonly workspaceName: string
  /** `avatarUrl` : avatar GitHub ; null : initiales. */
  readonly currentUser: { readonly name: string; readonly avatarUrl: string | null }
  readonly contextCount: number
  /** Collections avec leurs compteurs, système (« Sans collection ») comprise. */
  readonly collections: readonly Collection[]
  readonly scopeCounts: Readonly<Record<ScopeKind, number>>
  readonly tagNames: readonly string[]
  readonly mcpServer: { readonly status: McpServerStatus; readonly transport: string }
  /** Workspaces ouverts (Inactifs compris) dont l'utilisateur est membre. */
  readonly openWorkspaceCount: number
  /** Missions à traiter (à valider, prêtes, en cours) visibles de l'utilisateur. */
  readonly missionTodoCount: number
  /** Décisions qui attendent l'utilisateur : leur somme est le compteur « À traiter ». */
  readonly inbox: InboxCounts
}

export interface InboxCounts {
  /** Missions à valider. */
  readonly toValidate: number
  /** Questions sans réponse de ses workspaces ouverts. */
  readonly openQuestions: number
  /** Brouillons qu'il tient (jamais publiés, ou révisions en cours). */
  readonly myDrafts: number
}

export interface OverviewRepository {
  getOverview(): Promise<WorkspaceOverview>
}
