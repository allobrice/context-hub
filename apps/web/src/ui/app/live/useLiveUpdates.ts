import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'

import { useServices } from '../providers/servicesContext.ts'
import { invalidationFilters } from './liveInvalidation.ts'

/**
 * Abonne l'application au flux temps réel et invalide les requêtes concernées. À monter une seule
 * fois (`LiveUpdatesBridge`) : c'est cet abonné qui ouvre le flux partagé.
 */
export function useLiveUpdates(): void {
  const { live } = useServices()
  const queryClient = useQueryClient()
  useEffect(
    () =>
      live.subscribe((event) => {
        for (const filter of invalidationFilters(event)) {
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
