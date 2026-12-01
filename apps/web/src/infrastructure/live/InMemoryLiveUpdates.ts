import type { LiveEvent, LiveUpdates } from '../../application/ports/LiveUpdates.ts'
import { notifyAll } from './listeners.ts'

/**
 * Flux temps réel du mode in-memory : aucun serveur, donc aucun événement spontané. Les tests (et
 * une éventuelle démo) les produisent avec `emit` et simulent une coupure avec `setConnected`.
 */
export class InMemoryLiveUpdates implements LiveUpdates {
  private readonly listeners = new Set<(event: LiveEvent) => void>()
  private readonly connectedListeners = new Set<() => void>()
  private isConnected = true

  get connected(): boolean {
    return this.isConnected
  }

  subscribe(listener: (event: LiveEvent) => void): () => void {
    const entry = (event: LiveEvent) => {
      listener(event)
    }
    this.listeners.add(entry)
    return () => {
      this.listeners.delete(entry)
    }
  }

  onConnectedChange(listener: () => void): () => void {
    const entry = () => {
      listener()
    }
    this.connectedListeners.add(entry)
    return () => {
      this.connectedListeners.delete(entry)
    }
  }

  emit(event: LiveEvent): void {
    notifyAll(this.listeners, event)
  }

  setConnected(value: boolean): void {
    if (this.isConnected === value) return
    this.isConnected = value
    notifyAll(this.connectedListeners, undefined)
  }
}
