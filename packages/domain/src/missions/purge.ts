/**
 * Purge d'un lot de missions (action humaine, rien d'automatique) : règle pure, rejouée par le
 * serveur (qui fait autorité) et par l'adapter en mémoire. Rien de vivant ne disparaît : une mission
 * à valider, prête ou en cours bloque la purge de tout son lot.
 */
import type { Mission, MissionEvent, MissionStatus } from './types.ts'

/** Statuts d'une mission close : seuls ceux-là autorisent la purge du lot. */
export const PURGEABLE_STATUSES = [
  'done',
  'dropped',
  'expired',
] as const satisfies readonly MissionStatus[]

/** Statuts vivants, dans l'ordre du cycle de vie (le premier présent est cité dans le refus). */
export const LIVING_STATUSES = [
  'draft',
  'ready',
  'in_progress',
] as const satisfies readonly MissionStatus[]

export type BatchPurgeVerdict =
  | { readonly ok: true }
  /** Aucune mission visible : le lot n'existe pas pour ce viewer. */
  | { readonly ok: false; readonly reason: 'batch-empty' }
  | {
      readonly ok: false
      readonly reason: 'batch-not-closed'
      /** Missions vivantes (à valider, prêtes ou en cours). */
      readonly living: number
      /** Premier statut vivant du lot (ordre du cycle de vie). */
      readonly status: MissionStatus
    }

/** Vrai si le lot a au moins une mission visible et que toutes sont terminées, abandonnées ou expirées. */
export function canPurgeBatch(
  missions: Iterable<{ readonly status: MissionStatus }>,
): BatchPurgeVerdict {
  const found = new Set<MissionStatus>()
  let total = 0
  let living = 0
  for (const { status } of missions) {
    total += 1
    found.add(status)
    if (!isPurgeable(status)) living += 1
  }
  if (total === 0) return { ok: false, reason: 'batch-empty' }
  const status = LIVING_STATUSES.find((candidate) => found.has(candidate))
  if (status === undefined) return { ok: true }
  return { ok: false, reason: 'batch-not-closed', living, status }
}

function isPurgeable(status: MissionStatus): boolean {
  return PURGEABLE_STATUSES.some((closed) => closed === status)
}

/** Événement `purged` d'une mission supprimée avec son lot : il reste, la mission non. */
export function purgedEvent(
  mission: Pick<Mission, 'id' | 'slug' | 'title'>,
  userId: string,
  at: Date,
): MissionEvent {
  return {
    missionId: mission.id,
    missionSlug: mission.slug,
    missionTitle: mission.title,
    at: at.toISOString(),
    actor: { userId },
    type: 'purged',
    detail: null,
  }
}
