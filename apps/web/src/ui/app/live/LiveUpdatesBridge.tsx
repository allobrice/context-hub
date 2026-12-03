import { useLiveUpdates } from './useLiveUpdates.ts'

/** Ne rend rien : branche le flux temps réel sur le cache de requêtes, sous `QueryClientProvider`. */
export function LiveUpdatesBridge() {
  useLiveUpdates()
  return null
}
