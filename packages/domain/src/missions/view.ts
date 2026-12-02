/**
 * Mission servie (API, MCP, UI) : la mission et ses faits dérivés, calculés ici et jamais stockés.
 * Le store fournit les prérequis (lus sous verrou) ; les règles d'attente et d'approbation vivent
 * dans `dependencies.ts` et `approval.ts`.
 */
import { isHumanApproved } from './approval.ts'
import { isWaiting, type MissionPrerequisite } from './dependencies.ts'
import type { Mission, MissionView } from './types.ts'

export function toMissionView<M extends Mission>(
  mission: M,
  prerequisites: readonly MissionPrerequisite[],
): MissionView<M> {
  return {
    ...mission,
    dependsOn: prerequisites,
    waiting: isWaiting(mission, prerequisites),
    humanApproved: isHumanApproved(mission),
  }
}
