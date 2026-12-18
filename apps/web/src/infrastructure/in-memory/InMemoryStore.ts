import { COLLECTION_FIXTURES, type CollectionRecord } from '@mnemo/domain/fixtures/collections.ts'
import { CONTEXT_FIXTURES, type ContextRecord } from '@mnemo/domain/fixtures/contexts.ts'
import { MISSION_FIXTURES } from '@mnemo/domain/fixtures/missions.ts'
import { TAG_FIXTURES, type TagRecord } from '@mnemo/domain/fixtures/tags.ts'
import type { Mission, MissionEvent } from '@mnemo/domain/missions/types.ts'
import {
  DEMO_USERS,
  WORKSPACE_FIXTURES,
  type WorkspaceMemberFixture,
} from '@mnemo/domain/fixtures/workspaces.ts'
import type {
  Claim,
  Participant,
  Workspace,
  WorkspaceEntry,
} from '@mnemo/domain/workspaces/types.ts'
import type { MockMode } from './mockMode.ts'

/** État en mémoire partagé par les repositories (perdu au rechargement, voir CLAUDE.md). */
export interface InMemoryState {
  contexts: ContextRecord[]
  collections: CollectionRecord[]
  tags: TagRecord[]
  workspaces: WorkspaceRecord[]
  missions: MissionRecord[]
}

/** Une mission et son journal, remplacés à chaque transition par le repository in-memory. */
export interface MissionRecord {
  mission: Mission
  events: MissionEvent[]
  /** Identifiants des prérequis (missions du même lot), fixés à la création. */
  readonly dependsOn: readonly string[]
}

/** Un workspace et tout ce qui en dépend, mutable par le repository in-memory. */
export interface WorkspaceRecord {
  workspace: Workspace
  closedBy: string | null
  members: WorkspaceMemberFixture[]
  participants: Participant[]
  claims: Claim[]
  entries: WorkspaceEntry[]
  /**
   * Un webhook Teams est enregistré. L'in-memory ne garde jamais l'URL (un secret) et n'envoie rien :
   * il joue seulement le serveur (revue de l'URL, `notifyWebhookConfigured`).
   */
  notifyWebhookConfigured?: boolean
}

/**
 * Le lecteur de la démo (Brice, celui du jeton de dev côté serveur) est membre du workspace : comme
 * le serveur, la liste des workspaces et le compteur de la sidebar ne comptent que ceux-là.
 */
export function isReaderMember(record: WorkspaceRecord): boolean {
  return record.members.some((member) => member.userId === DEMO_USERS.brice.id)
}

export function createDemoState(): InMemoryState {
  return {
    contexts: [...CONTEXT_FIXTURES],
    collections: [...COLLECTION_FIXTURES],
    tags: [...TAG_FIXTURES],
    workspaces: WORKSPACE_FIXTURES.map((fixture) => ({
      workspace: fixture.workspace,
      closedBy: fixture.workspace.closedAt === null ? null : fixture.workspace.createdBy,
      members: [...fixture.members],
      participants: [...fixture.participants],
      claims: [...fixture.claims],
      entries: [...fixture.entries],
    })),
    missions: MISSION_FIXTURES.map((fixture) => ({
      mission: fixture.mission,
      events: [...fixture.events],
      dependsOn: fixture.dependsOn.flatMap(
        (slug) => MISSION_FIXTURES.find(({ mission }) => mission.slug === slug)?.mission.id ?? [],
      ),
    })),
  }
}

/** Vue de l'état selon le mode : `empty` présente un espace sans aucune donnée (maquettes 04 et 20). */
export function visibleState(state: InMemoryState, mode: MockMode): InMemoryState {
  if (mode === 'empty')
    return { contexts: [], collections: [], tags: [], workspaces: [], missions: [] }
  if (mode === 'inbox-empty') return withoutDecisions(state)
  return state
}

/**
 * `inbox-empty` (accueil vide) : ni mission à valider, ni question, ni brouillon. Lecture seulement :
 * les écritures de ce mode ne sont pas fidèles (copies des workspaces).
 */
function withoutDecisions(state: InMemoryState): InMemoryState {
  return {
    ...state,
    contexts: state.contexts.filter(({ context }) => context.draft === null),
    missions: state.missions.filter(({ mission }) => mission.status !== 'draft'),
    workspaces: state.workspaces.map((record) => ({
      ...record,
      entries: record.entries.filter((entry) => entry.kind !== 'question'),
    })),
  }
}

/**
 * Ajoute une entrée au journal d'un workspace : `seq` suivant, sans trou, et activité du workspace
 * mise à jour (comme le serveur). Partagé par les repositories des workspaces et des missions.
 */
/** Entrée à ajouter : `replyTo` absent = null (entrée qui ne répond à rien). */
export type NewInMemoryEntry = Omit<
  WorkspaceEntry,
  'workspaceId' | 'seq' | 'createdAt' | 'replyTo'
> &
  Partial<Pick<WorkspaceEntry, 'replyTo'>>

export function appendEntry(
  record: WorkspaceRecord,
  entry: NewInMemoryEntry,
  at: Date,
): WorkspaceEntry {
  const createdAt = at.toISOString()
  const created: WorkspaceEntry = {
    ...entry,
    replyTo: entry.replyTo ?? null,
    workspaceId: record.workspace.id,
    seq: record.entries.length + 1,
    createdAt,
  }
  record.entries.push(created)
  record.workspace = { ...record.workspace, lastActivityAt: createdAt }
  return created
}
