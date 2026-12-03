import { describe, expect, it, vi } from 'vitest'

import { InMemoryLiveUpdates } from './InMemoryLiveUpdates.ts'

describe('InMemoryLiveUpdates', () => {
  it('est connecté par défaut et relaie `emit` aux abonnés', () => {
    const live = new InMemoryLiveUpdates()
    const listener = vi.fn()
    const unsubscribe = live.subscribe(listener)

    expect(live.connected).toBe(true)
    live.emit({ kind: 'changed', domains: ['contexts'] })
    unsubscribe()
    live.emit({ kind: 'resync' })

    expect(listener).toHaveBeenCalledExactlyOnceWith({ kind: 'changed', domains: ['contexts'] })
  })

  it('ne prévient de `setConnected` que sur un vrai changement', () => {
    const live = new InMemoryLiveUpdates()
    const changes = vi.fn()
    live.onConnectedChange(changes)

    live.setConnected(true)
    live.setConnected(false)

    expect(live.connected).toBe(false)
    expect(changes).toHaveBeenCalledTimes(1)
  })
})
