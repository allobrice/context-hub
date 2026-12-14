import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'

import type { LiveDomain } from '@mnemo/domain/live/events.ts'
import type { LiveUpdates } from '../../../application/ports/LiveUpdates.ts'
import { missionKeys } from '../../features/missions/shared/useMissions.ts'
import { useServices } from '../providers/servicesContext.ts'
import { invalidationFilters } from './liveInvalidation.ts'

/**
 * Abonne l'application au flux temps réel et invalide les requêtes concernées. À monter une seule
 * fois (`LiveUpdatesBridge`) : c'est cet abonné qui ouvre le flux partagé.
 */
export function useLiveUpdates(): void {
  const { live } = useServices()
  const queryClient = useQueryClient()
  // Mémorise la première connexion même hors des écrans qui affichent l'indicateur.
  useEffect(() => live.onConnectedChange(() => void statusOf(live)), [live])
  useEffect(
    () =>
      live.subscribe((event) => {
        // Validation en lot en cours : elle relit les missions à sa fin (`useValidateMissions`).
        const paused: readonly LiveDomain[] =
          queryClient.isMutating({ mutationKey: missionKeys.validateMany }) > 0 ? ['missions'] : []
        for (const filter of invalidationFilters(event, paused)) {
          void queryClient.invalidateQueries(filter)
        }
      }),
    [live, queryClient],
  )
}

/** Vrai tant que le flux temps réel est ouvert ; faux, le journal retombe sur le polling. */
export function useLiveConnected(): boolean {
  const { live } = useServices()
  return useSyncExternalStore(
    (onChange) => live.onConnectedChange(onChange),
    () => live.connected,
  )
}

export type LiveStatus = 'pending' | 'live' | 'lost'

/** Flux déjà connectés au moins une fois (par instance) : distingue « pas encore » de « coupé ». */
const everConnected = new WeakSet<LiveUpdates>()

function statusOf(live: LiveUpdates): LiveStatus {
  if (live.connected) {
    everConnected.add(live)
    return 'live'
  }
  return everConnected.has(live) ? 'lost' : 'pending'
}

/** `pending` : jamais connecté depuis le démarrage ; `lost` : coupé après avoir été connecté. */
export function useLiveStatus(): LiveStatus {
  const { live } = useServices()
  return useSyncExternalStore(
    (onChange) => live.onConnectedChange(onChange),
    () => statusOf(live),
  )
}
