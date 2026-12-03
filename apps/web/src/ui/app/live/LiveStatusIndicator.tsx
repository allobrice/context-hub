import { LiveIndicator } from '../../components/LiveIndicator/LiveIndicator.tsx'
import { useLiveStatus } from './useLiveUpdates.ts'

/**
 * « En direct » des écrans de missions. Masqué avant la première connexion du flux (sinon
 * « interrompu » clignoterait à chaque chargement) ; « interrompu » seulement après une coupure.
 */
export function LiveStatusIndicator() {
  const status = useLiveStatus()
  if (status === 'pending') return null
  return <LiveIndicator connected={status === 'live'} />
}
