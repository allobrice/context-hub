import type { ScopeKind } from '@mnemo/domain/context/types.ts'
import type { Collection } from '@mnemo/domain/taxonomy/types.ts'

import type { ContextStore } from '../ports/ContextStore.ts'
import type { UserStore } from '../ports/UserStore.ts'
import type { MissionService } from '../missions/MissionService.ts'
import type { WorkspaceService } from '../workspaces/WorkspaceService.ts'
import type { TaxonomyStore } from '../ports/TaxonomyStore.ts'
import type { User, Viewer } from '../viewer.ts'
import { githubAvatarUrl } from './githubAvatar.ts'

export interface WorkspaceOverview {
  readonly workspaceName: string
  readonly currentUser: { readonly name: string; readonly avatarUrl: string | null }
  readonly contextCount: number
  readonly collections: readonly Collection[]
  readonly scopeCounts: Readonly<Record<ScopeKind, number>>
  readonly tagNames: readonly string[]
  readonly mcpServer: { readonly status: 'online' | 'offline'; readonly transport: string }
  /** Workspaces ouverts dont l'utilisateur est membre (compteur « Workspaces » de la sidebar). */
  readonly openWorkspaceCount: number
  /** Missions à traiter (compteur « Missions » de la sidebar). */
  readonly missionTodoCount: number
  /** Décisions qui attendent l'utilisateur (compteur « À traiter », SPEC-UX §1). */
  readonly inbox: {
    readonly toValidate: number
    readonly openQuestions: number
    readonly myDrafts: number
  }
}

/** Données de navigation (sidebar), calculées pour l'utilisateur authentifié. */
export class OverviewService {
  constructor(
    private readonly contexts: ContextStore,
    private readonly taxonomy: TaxonomyStore,
    private readonly workspaceName: string,
    private readonly workspaces: WorkspaceService,
    private readonly missions: MissionService,
    private readonly users: Pick<UserStore, 'find'>,
  ) {}

  async overview(user: User, viewer: Viewer): Promise<WorkspaceOverview> {
    const [
      scopeCounts,
      contextCount,
      collections,
      tags,
      workspaces,
      missionCounts,
      account,
      myDrafts,
    ] = await Promise.all([
      this.contexts.countByScope(viewer),
      this.contexts.countActive(viewer),
      this.taxonomy.listCollections(viewer),
      this.taxonomy.listTags(viewer),
      this.workspaces.list(viewer, 'open'),
      this.missions.filterCounts(viewer),
      this.users.find(user.id),
      this.contexts.countDraftsOf(viewer),
    ])
    // Les workspaces ouverts déjà lus : `listForMember` n'est pas relu pour le compteur.
    const openQuestions = await this.workspaces.countOpenQuestionsIn(workspaces.items)
    const githubId = account?.githubId ?? null
    return {
      workspaceName: this.workspaceName,
      currentUser: {
        name: user.name,
        avatarUrl: githubId === null ? null : githubAvatarUrl(githubId),
      },
      contextCount,
      collections,
      scopeCounts,
      tagNames: tags.map((tag) => tag.name).sort((a, b) => a.localeCompare(b, 'fr')),
      // Ce serveur sert lui-même /mcp : s'il répond, le serveur MCP est en ligne.
      mcpServer: { status: 'online', transport: 'HTTP' },
      openWorkspaceCount: workspaces.counts.open,
      missionTodoCount: missionCounts.todo,
      inbox: {
        toValidate: missionCounts.to_validate,
        openQuestions,
        myDrafts,
      },
    }
  }
}
