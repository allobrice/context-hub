import type { Viewer } from '../viewer.ts'

/**
 * Journal du workspace auquel un lot de missions est rattaché : la session mère y suit l'avancement
 * (entrées `system/mission`). Port étroit : les missions ne voient du workspace que son identifiant.
 */
export interface MissionJournal {
  /**
   * Workspace auquel rattacher une nouvelle mission : le créateur doit en être membre, et il doit
   * être ouvert. @throws WorkspaceNotFoundError, WorkspaceForbiddenError, WorkspaceClosedError
   */
  resolve(viewer: Viewer, workspaceSlug: string): Promise<{ readonly id: string }>
  /** Entrée système `mission`, déjà assainie (`missionJournalLine`). @throws WorkspaceClosedError */
  record(workspaceId: string, line: string): Promise<void>
}
