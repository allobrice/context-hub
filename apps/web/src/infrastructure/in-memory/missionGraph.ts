/**
 * Faits que le serveur lit sous verrou autour d'une mission (prérequis, dépendantes), lus ici dans
 * l'état en mémoire. Les règles (attente, revue des dépendances, cycle de vie) restent au domaine.
 */
import type {
  FoundDependency,
  MissionPrerequisite,
} from '@context-hub/domain/missions/dependencies.ts'

import type { InMemoryState, MissionRecord } from './InMemoryStore.ts'

/** Prérequis d'une mission (slug, titre, statut courant), dans l'ordre de la création. */
export function prerequisitesOf(
  state: InMemoryState,
  record: MissionRecord,
): MissionPrerequisite[] {
  return record.dependsOn.flatMap((id) => {
    const found = state.missions.find(({ mission }) => mission.id === id)?.mission
    return found === undefined
      ? []
      : [{ slug: found.slug, title: found.title, status: found.status }]
  })
}

/** Missions qui dépendent de `missionId`. */
export function dependentsOf(state: InMemoryState, missionId: string): MissionRecord[] {
  return state.missions.filter((record) => record.dependsOn.includes(missionId))
}

/** Missions citées en dépendance, parmi celles que l'utilisateur voit (comme `dependenciesIn`). */
export function foundDependencies(
  visible: readonly MissionRecord[],
  slugs: readonly string[],
): FoundDependency[] {
  return visible
    .filter(({ mission }) => slugs.includes(mission.slug))
    .map(({ mission }) => ({
      slug: mission.slug,
      batchId: mission.origin.batchId,
      status: mission.status,
      scope: mission.scope,
    }))
}
