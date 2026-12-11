/**
 * Validation en lot (SPEC-UX §2) : chaque mission passe par l'action humaine gardée existante
 * (`validate` avec `expectedUpdatedAt`), une à la fois. Pas d'atomicité voulue : une mission qui a
 * changé depuis son affichage est signalée et laissée à revoir, les autres sont validées.
 */
import { MissionConflictError } from '@mnemo/domain/missions/errors.ts'
import { isUnauthorized } from '../errors.ts'
import type { MissionRepository } from '../ports/MissionRepository.ts'

/** Mission telle qu'affichée : `updatedAt` sert de garde (MissionConflictError si elle a changé). */
export interface MissionToValidate {
  readonly slug: string
  readonly updatedAt: string
}

/** `T` : ce que renvoie `validate` (le détail de la mission validée). */
export interface BatchValidationResult<T = Awaited<ReturnType<MissionRepository['validate']>>> {
  /** Missions validées, dans l'ordre demandé. */
  readonly validated: readonly T[]
  /** Missions modifiées depuis leur affichage (reprises, modifiées) : à revoir. */
  readonly conflicts: readonly string[]
  /** Autres refus (transition, réseau…), avec l'erreur, pour un message par mission. */
  readonly failed: readonly { readonly slug: string; readonly error: unknown }[]
}

/**
 * Valide les missions une par une, sans s'arrêter au premier refus. Une session expirée (401)
 * arrête le lot : toutes les suivantes échoueraient de même.
 * @throws UnauthorizedError
 */
export async function validateMissions<T>(
  missions: { validate(slug: string, expectedUpdatedAt?: string): Promise<T> },
  items: readonly MissionToValidate[],
  onValidated?: (detail: T) => void,
): Promise<BatchValidationResult<T>> {
  const validated: T[] = []
  const conflicts: string[] = []
  const failed: { slug: string; error: unknown }[] = []
  for (const { slug, updatedAt } of items) {
    try {
      const detail = await missions.validate(slug, updatedAt)
      validated.push(detail)
      onValidated?.(detail)
    } catch (error) {
      if (isUnauthorized(error)) throw error
      if (error instanceof MissionConflictError) conflicts.push(slug)
      else failed.push({ slug, error })
    }
  }
  return { validated, conflicts, failed }
}
