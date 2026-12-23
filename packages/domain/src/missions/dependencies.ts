/**
 * Dépendances entre missions d'un même lot : une mission prête dont un prérequis n'est pas terminé
 * est « en attente ». L'attente est DÉRIVÉE (comme « Inactif » pour un workspace), pas un statut :
 * la mission reste `ready` ; le store compte les prérequis ouverts et passe ce fait au cycle de vie.
 *
 * Une mission ne dépend que de missions existantes de son lot : le graphe est acyclique par
 * construction (une mission ne peut pas citer une mission créée après elle). Une mission liée à
 * d'autres (prérequis ou dépendante) ne change donc pas de lot (`reviewBatchChange`).
 */
import type { Scope } from '../context/types.ts'
import type { MissionRuleViolation } from './review.ts'
import { MISSION_MAX_DEPENDENCIES, type Mission, type MissionStatus } from './types.ts'

/** Prérequis tel qu'il est affiché et transporté : de quoi dire ce qu'on attend. */
export interface MissionPrerequisite {
  readonly slug: string
  readonly title: string
  readonly status: MissionStatus
}

/** Mission citée en dépendance, telle que le store l'a trouvée. */
export interface FoundDependency {
  readonly slug: string
  readonly batchId: string | null
  readonly status: MissionStatus
  readonly scope: Scope
}

function sameScope(a: Scope, b: Scope): boolean {
  switch (a.kind) {
    case 'personal':
      return b.kind === 'personal' && b.owner === a.owner
    case 'project':
      return b.kind === 'project' && b.repo === a.repo
    case 'team':
      return b.kind === 'team' && b.team === a.team
  }
}

/** Prérequis non terminés (statut autre que `done`), dans l'ordre reçu. */
export function pendingPrerequisites(
  prereqs: readonly MissionPrerequisite[],
): MissionPrerequisite[] {
  return prereqs.filter((prereq) => prereq.status !== 'done')
}

/** Statuts d'un prérequis qui ne passera pas à `done` de lui-même (seul un humain le rouvre). */
const CLOSED_STATUSES: ReadonlySet<MissionStatus> = new Set(['expired', 'dropped'])

/** Statuts d'un prérequis qui peut encore aboutir (exportés pour les requêtes du store). */
export const LIVE_PREREQUISITE_STATUSES = [
  'draft',
  'ready',
  'in_progress',
] as const satisfies readonly MissionStatus[]
const LIVE_STATUSES: ReadonlySet<MissionStatus> = new Set(LIVE_PREREQUISITE_STATUSES)

/**
 * Prérequis encore vivants (à valider, prêts ou en cours), dans l'ordre reçu. Un prérequis abandonné
 * ou expiré ne passera pas à `done` sans être rouvert : il bloque la prise, mais ne retient plus l'expiration.
 */
export function livePrerequisites(prereqs: readonly MissionPrerequisite[]): MissionPrerequisite[] {
  return prereqs.filter((prereq) => LIVE_STATUSES.has(prereq.status))
}

/** En attente : prête, avec au moins un prérequis non terminé. */
export function isWaiting(
  mission: Pick<Mission, 'status'>,
  prereqs: readonly MissionPrerequisite[],
): boolean {
  return mission.status === 'ready' && pendingPrerequisites(prereqs).length > 0
}

/**
 * Dépendances demandées à la création : au plus `MISSION_MAX_DEPENDENCIES`, sans doublon, toutes
 * trouvées (`found` : missions existantes et visibles), toutes du lot `batchId` et de la portée
 * `scope` de la nouvelle mission (sinon le titre d'un prérequis serait servi à des lecteurs qui ne le
 * voient pas), aucune expirée ni abandonnée (la nouvelle mission attendrait un prérequis qui
 * n'aboutira jamais). Un prérequis `done` reste accepté. Une mission hors lot (`batchId` null) ne peut
 * dépendre de rien.
 */
export function reviewDependencies(
  dependsOn: readonly string[],
  batchId: string | null,
  scope: Scope,
  found: readonly FoundDependency[],
): MissionRuleViolation[] {
  const violations = new Set<MissionRuleViolation>()
  if (dependsOn.length > MISSION_MAX_DEPENDENCIES) violations.add('too-many-dependencies')
  if (new Set(dependsOn).size !== dependsOn.length) violations.add('duplicate-dependency')
  const bySlug = new Map(found.map((mission) => [mission.slug, mission]))
  for (const slug of dependsOn) {
    const mission = bySlug.get(slug)
    if (mission === undefined) violations.add('unknown-dependency')
    else if (batchId === null || mission.batchId !== batchId) {
      violations.add('dependency-outside-batch')
    } else if (!sameScope(mission.scope, scope)) violations.add('dependency-outside-scope')
    else if (CLOSED_STATUSES.has(mission.status)) violations.add('dependency-closed')
  }
  return [...violations]
}

/**
 * Changement de lot par « Modifier ». `links` : prérequis et dépendantes de la mission, comptés par le
 * store sous verrou. Un lien ne traverse jamais deux lots : une mission liée garde le sien.
 */
export function reviewBatchChange(
  before: string | null,
  after: string | null,
  links: number,
): MissionRuleViolation[] {
  return before !== after && links > 0 ? ['batch-locked'] : []
}
