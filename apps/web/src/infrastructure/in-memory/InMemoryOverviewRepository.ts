import { countStatuses, toFilterCounts } from '@mnemo/domain/missions/counts.ts'
import type {
  WorkspaceOverview,
  OverviewRepository,
} from '../../application/ports/OverviewRepository.ts'
import type { Context } from '@mnemo/domain/context/types.ts'
import { countBy } from '@mnemo/domain/library/criteria.ts'
import type { Collection } from '@mnemo/domain/taxonomy/types.ts'
import { UNCATEGORIZED_COLLECTION_ID } from '@mnemo/domain/taxonomy/types.ts'
import type { CollectionRecord } from '@mnemo/domain/fixtures/collections.ts'
import { isReaderMember, visibleState, type InMemoryState } from './InMemoryStore.ts'
import { myDraftsOf, openQuestionsOf } from './inbox.ts'
import { simulateSecondary, type SimulationOptions } from './simulation.ts'

/** Compteurs d'une collection, calculés à partir des contextes. */
export function toCollection(record: CollectionRecord, contexts: readonly Context[]): Collection {
  const members = contexts.filter(
    (context) => (context.collectionId ?? UNCATEGORIZED_COLLECTION_ID) === record.id,
  )
  return {
    ...record,
    contextCount: members.length,
    publishedCount: members.filter((context) => context.status === 'published').length,
  }
}

export class InMemoryOverviewRepository implements OverviewRepository {
  constructor(
    private readonly state: InMemoryState,
    private readonly simulation: SimulationOptions,
  ) {}

  getOverview(): Promise<WorkspaceOverview> {
    return simulateSecondary(this.simulation, () => {
      const {
        contexts: records,
        collections,
        tags,
      } = visibleState(this.state, this.simulation.mode())
      const contexts = records.map((record) => record.context)
      const mode = this.simulation.mode()
      const missionCounts = toFilterCounts(
        countStatuses(
          mode === 'missions-empty'
            ? []
            : visibleState(this.state, mode).missions.map(({ mission }) => mission),
        ),
      )
      const workspaces = mode === 'ws-empty' ? [] : visibleState(this.state, mode).workspaces
      // `ws-closed` présente tout workspace fermé : aucune question ouverte (comme la liste).
      const questionWorkspaces = mode === 'ws-closed' ? [] : workspaces
      // Comme le serveur (`countByScope`) : les archivés ne sont pas comptés.
      const byScope = countBy(
        contexts.filter((context) => context.status !== 'archived'),
        (context) => context.scope.kind,
      )
      return {
        workspaceName: 'Espace AlloVoisins',
        // Démo hors ligne : pas d'image distante, initiales.
        currentUser: { name: 'Brice', avatarUrl: null },
        // Comme le serveur (`countActive`) : les archivés ne sont pas comptés.
        contextCount: contexts.filter((context) => context.status !== 'archived').length,
        collections: collections.map((record) => toCollection(record, contexts)),
        scopeCounts: {
          personal: byScope.get('personal') ?? 0,
          project: byScope.get('project') ?? 0,
          team: byScope.get('team') ?? 0,
        },
        tagNames: tags.map((tag) => tag.name).sort((a, b) => a.localeCompare(b, 'fr')),
        mcpServer: { status: 'online', transport: 'HTTP' },
        // Comme le serveur (`workspaces.list(viewer, 'open')`) : workspaces ouverts dont le lecteur
        // est membre.
        openWorkspaceCount:
          this.simulation.mode() === 'ws-empty'
            ? 0
            : visibleState(this.state, this.simulation.mode()).workspaces.filter(
                (record) => record.workspace.status === 'open' && isReaderMember(record),
              ).length,
        missionTodoCount: missionCounts.todo,
        inbox: {
          toValidate: missionCounts.to_validate,
          openQuestions: openQuestionsOf(questionWorkspaces).length,
          myDrafts: myDraftsOf(contexts).length,
        },
      }
    })
  }
}
