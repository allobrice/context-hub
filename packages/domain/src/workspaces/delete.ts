/**
 * Suppression d'un workspace (action humaine, rien d'automatique) : règle pure, rejouée par le
 * serveur (qui fait autorité, sous verrou) et par l'adapter en mémoire. Rien de vivant ne disparaît :
 * le journal d'un workspace ouvert, ou une mission vivante qui y est rattachée, bloquent la suppression.
 */
import { LIVING_STATUSES } from '../missions/purge.ts'
import type { Workspace } from './types.ts'

export { LIVING_STATUSES as WORKSPACE_LIVE_MISSION_STATUSES }

export type WorkspaceDeleteVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'workspace-open' }
  | {
      readonly ok: false
      readonly reason: 'workspace-has-live-missions'
      /** Missions vivantes (à valider, prêtes ou en cours) rattachées au workspace. */
      readonly live: number
    }

/** Vrai si le workspace est fermé et ne porte plus aucune mission vivante. */
export function canDeleteWorkspace(
  workspace: Pick<Workspace, 'status'>,
  liveMissionCount: number,
): WorkspaceDeleteVerdict {
  if (workspace.status !== 'closed') return { ok: false, reason: 'workspace-open' }
  if (liveMissionCount > 0) {
    return { ok: false, reason: 'workspace-has-live-missions', live: liveMissionCount }
  }
  return { ok: true }
}
