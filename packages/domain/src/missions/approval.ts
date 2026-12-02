import type { Mission } from './types.ts'

/**
 * Une mission est « approuvée par un humain » si un humain l'a validée, ou si un humain l'a créée
 * (`origin.session === null`) : seules ces missions peuvent être déroulées sans nouvel accord.
 */
export function isHumanApproved(mission: Pick<Mission, 'validation' | 'origin'>): boolean {
  return mission.validation !== null || mission.origin.session === null
}
