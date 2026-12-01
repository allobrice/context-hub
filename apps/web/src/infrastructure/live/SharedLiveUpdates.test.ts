import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LiveEvent, LiveUpdates } from '../../application/ports/LiveUpdates.ts'
import { createSharedLiveUpdates } from './SharedLiveUpdates.ts'

type SourceListener =
  ((this: EventSource, event: MessageEvent) => unknown) | EventListenerOrEventListenerObject

/** Faux `EventSource` : le test pilote `open` / `ready` / `changed` / `error`. */
class FakeEventSource implements EventSource {
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 2
  readonly withCredentials = false
  onerror: EventSource['onerror'] = null
  onmessage: EventSource['onmessage'] = null
  onopen: EventSource['onopen'] = null
  readyState: number = this.CONNECTING
  private readonly listeners = new Map<string, Set<SourceListener>>()

  constructor(readonly url: string) {}

  addEventListener<K extends keyof EventSourceEventMap>(
    type: K,
    listener: (this: EventSource, event: EventSourceEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void
  addEventListener(
    type: string,
    listener: SourceListener,
    options?: boolean | AddEventListenerOptions,
  ): void
  addEventListener(type: string, listener: SourceListener): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener<K extends keyof EventSourceEventMap>(
    type: K,
    listener: (this: EventSource, event: EventSourceEventMap[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void
  removeEventListener(
    type: string,
    listener: SourceListener,
    options?: boolean | EventListenerOptions,
  ): void
  removeEventListener(type: string, listener: SourceListener): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatchEvent(event: Event): boolean {
    if (!(event instanceof MessageEvent)) return true
    for (const listener of this.listeners.get(event.type) ?? []) {
      if (typeof listener === 'function') listener.call(this, event)
      else listener.handleEvent(event)
    }
    return true
  }

  close(): void {
    this.readyState = this.CLOSED
  }

  serverEvent(type: string, data: string): void {
    this.readyState = this.OPEN
    this.dispatchEvent(new MessageEvent(type, { data }))
  }

  ready(): void {
    this.serverEvent('ready', '{}')
  }

  fail(closed = false): void {
    this.readyState = closed ? this.CLOSED : this.CONNECTING
    this.dispatchEvent(new MessageEvent('error'))
  }
}

/** Faux `BroadcastChannel` : distribue (de façon asynchrone) aux autres canaux du même nom. */
class FakeChannel extends EventTarget implements BroadcastChannel {
  onmessage: BroadcastChannel['onmessage'] = null
  onmessageerror: BroadcastChannel['onmessageerror'] = null
  closed = false

  constructor(
    private readonly bus: Set<FakeChannel>,
    readonly name: string,
  ) {
    super()
    bus.add(this)
  }

  postMessage(message: unknown): void {
    if (this.closed) throw new Error('canal fermé')
    const data = structuredClone(message)
    for (const other of this.bus) {
      if (other === this || other.name !== this.name) continue
      queueMicrotask(() => {
        if (!other.closed) other.dispatchEvent(new MessageEvent('message', { data }))
      })
    }
  }

  close(): void {
    this.closed = true
    this.bus.delete(this)
  }
}

interface PendingRequest {
  readonly name: string
  readonly callback: LockGrantedCallback<unknown>
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
}

/** Faux `LockManager` exclusif, partagé par les « onglets » d'un test. */
class FakeLockManager implements LockManager {
  readonly held = new Set<string>()
  private readonly queue: PendingRequest[] = []

  request<T>(name: string, callback: LockGrantedCallback<T>): Promise<T>
  request<T>(name: string, options: LockOptions, callback: LockGrantedCallback<T>): Promise<T>
  request(
    name: string,
    optionsOrCallback: LockOptions | LockGrantedCallback<unknown>,
    maybeCallback?: LockGrantedCallback<unknown>,
  ): Promise<unknown> {
    const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
    if (callback === undefined) return Promise.reject(new TypeError('callback manquant'))
    return new Promise((resolve, reject) => {
      if (options.ifAvailable === true && this.held.has(name)) {
        Promise.resolve(callback(null)).then(resolve, reject)
        return
      }
      const request: PendingRequest = { name, callback, resolve, reject }
      options.signal?.addEventListener('abort', () => {
        const index = this.queue.indexOf(request)
        if (index === -1) return
        this.queue.splice(index, 1)
        reject(new DOMException('aborted', 'AbortError'))
      })
      this.queue.push(request)
      this.grant()
    })
  }

  query(): Promise<LockManagerSnapshot> {
    return Promise.resolve({})
  }

  private grant(): void {
    for (const request of [...this.queue]) {
      if (this.held.has(request.name)) continue
      this.queue.splice(this.queue.indexOf(request), 1)
      this.held.add(request.name)
      const lock: Lock = { name: request.name, mode: 'exclusive' }
      Promise.resolve()
        .then(() => request.callback(lock))
        .then(request.resolve, request.reject)
        .finally(() => {
          this.held.delete(request.name)
          this.grant()
        })
    }
  }
}

/** Un « navigateur » : flux, canaux et verrous partagés entre plusieurs onglets. */
function browser({ withLocks = true }: { withLocks?: boolean } = {}) {
  const sources: FakeEventSource[] = []
  const bus = new Set<FakeChannel>()
  const locks = new FakeLockManager()
  const tab = () =>
    createSharedLiveUpdates({
      url: '/api/events',
      deps: {
        eventSource: (url) => {
          const source = new FakeEventSource(url)
          sources.push(source)
          return source
        },
        channel: (name) => new FakeChannel(bus, name),
        locks: withLocks ? locks : undefined,
      },
    })
  const openSources = () => sources.filter((source) => source.readyState !== source.CLOSED)
  return { sources, openSources, bus, locks, tab }
}

/** Laisse passer microtâches et tâches (verrous, messages du canal). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function listen(live: LiveUpdates) {
  const events: LiveEvent[] = []
  const unsubscribe = live.subscribe((event) => events.push(event))
  return { events, unsubscribe }
}

function lastSource(sources: readonly FakeEventSource[]): FakeEventSource {
  const source = sources.at(-1)
  if (source === undefined) throw new Error('aucun EventSource ouvert')
  return source
}

const subscriptions: (() => void)[] = []
afterEach(() => {
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe()
  vi.useRealTimers()
})

function track<T extends { unsubscribe: () => void }>(subscription: T): T {
  subscriptions.push(subscription.unsubscribe)
  return subscription
}

describe('createSharedLiveUpdates', () => {
  it("n'ouvre le flux qu'au premier abonné, et un seul EventSource pour deux onglets", async () => {
    const { sources, tab } = browser()
    const a = tab()
    const b = tab()
    await flush()
    expect(sources).toHaveLength(0)

    track(listen(a))
    track(listen(b))
    await flush()

    expect(sources).toHaveLength(1)
    expect(lastSource(sources).url).toBe('/api/events')
  })

  it('relaie un `changed` reçu par le meneur aux listeners des deux onglets', async () => {
    const { sources, tab } = browser()
    const a = track(listen(tab()))
    const b = track(listen(tab()))
    await flush()

    const source = lastSource(sources)
    source.ready()
    source.serverEvent('changed', JSON.stringify({ domains: ['contexts', 'missions'] }))
    await flush()

    const expected: LiveEvent = { kind: 'changed', domains: ['contexts', 'missions'] }
    expect(a.events).toEqual([expected])
    expect(b.events).toEqual([expected])
  })

  it("partage l'état de connexion, y compris avec un onglet arrivé après le `ready`", async () => {
    const { sources, tab } = browser()
    const leader = tab()
    track(listen(leader))
    await flush()
    lastSource(sources).ready()
    await flush()
    expect(leader.connected).toBe(true)

    const follower = tab()
    const changes = vi.fn()
    follower.onConnectedChange(changes)
    track(listen(follower))
    await flush()

    expect(follower.connected).toBe(true)
    expect(changes).toHaveBeenCalledTimes(1)
  })

  it('libération du verrou : le suiveur ouvre le flux et émet `resync` des deux côtés', async () => {
    const { sources, openSources, tab } = browser()
    const first = track(listen(tab()))
    const second = tab()
    const third = tab()
    const b = track(listen(second))
    const c = track(listen(third))
    await flush()
    lastSource(sources).ready()
    await flush()

    first.unsubscribe()
    await flush()

    expect(sources).toHaveLength(2)
    expect(openSources()).toHaveLength(1)
    expect(second.connected).toBe(false)
    expect(third.connected).toBe(false)

    lastSource(sources).ready()
    await flush()

    expect(b.events).toEqual([{ kind: 'resync' }])
    expect(c.events).toEqual([{ kind: 'resync' }])
    expect(second.connected).toBe(true)
    expect(third.connected).toBe(true)
  })

  it('reconnexion après erreur : `connected` repasse à faux puis vrai, et `resync` suit le `ready`', async () => {
    const { sources, tab } = browser()
    const live = tab()
    const { events } = track(listen(live))
    await flush()
    const source = lastSource(sources)

    source.ready()
    expect(live.connected).toBe(true)
    expect(events).toEqual([])

    source.fail()
    expect(live.connected).toBe(false)
    expect(events).toEqual([])

    source.ready()
    expect(live.connected).toBe(true)
    expect(events).toEqual([{ kind: 'resync' }])
  })

  it('rouvre le flux quand le navigateur abandonne (EventSource fermé après une erreur)', async () => {
    vi.useFakeTimers()
    const { sources, openSources, tab } = browser({ withLocks: false })
    const live = tab()
    const { events } = track(listen(live))
    lastSource(sources).ready()

    lastSource(sources).fail(true)
    expect(live.connected).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(sources).toHaveLength(2)
    expect(openSources()).toHaveLength(1)
    lastSource(sources).ready()
    expect(events).toEqual([{ kind: 'resync' }])
  })

  it('ignore un `changed` sans domaine connu, du JSON cassé ou une forme inattendue', async () => {
    const { sources, tab } = browser()
    const a = track(listen(tab()))
    const b = track(listen(tab()))
    await flush()
    const source = lastSource(sources)
    source.ready()

    source.serverEvent('changed', JSON.stringify({ domains: ['users'] }))
    source.serverEvent('changed', JSON.stringify({ domains: ['future'] }))
    source.serverEvent('changed', '{"domains": [')
    source.serverEvent('changed', JSON.stringify({ domains: [] }))
    source.serverEvent('changed', JSON.stringify({ domains: 'contexts' }))
    source.serverEvent('changed', JSON.stringify(['contexts']))
    await flush()

    expect(a.events).toEqual([])
    expect(b.events).toEqual([])
  })

  it('compatibilité ascendante : champ en trop accepté, domaines inconnus écartés', async () => {
    const { sources, tab } = browser()
    const a = track(listen(tab()))
    const b = track(listen(tab()))
    await flush()
    const source = lastSource(sources)
    source.ready()

    // Un serveur plus récent qu'un onglet resté ouvert : nouveau champ, nouveau domaine.
    source.serverEvent('changed', JSON.stringify({ domains: ['contexts'], id: 'x' }))
    source.serverEvent('changed', JSON.stringify({ domains: ['missions', 'future'] }))
    await flush()

    const expected: LiveEvent[] = [
      { kind: 'changed', domains: ['contexts'] },
      { kind: 'changed', domains: ['missions'] },
    ]
    expect(a.events).toEqual(expected)
    expect(b.events).toEqual(expected)
  })

  it('sans `navigator.locks`, chaque onglet ouvre son propre EventSource', async () => {
    const { sources, tab } = browser({ withLocks: false })
    const a = track(listen(tab()))
    const b = track(listen(tab()))
    await flush()

    expect(sources).toHaveLength(2)
    sources[0]?.ready()
    sources[0]?.serverEvent('changed', JSON.stringify({ domains: ['taxonomy'] }))
    await flush()

    expect(a.events).toEqual([{ kind: 'changed', domains: ['taxonomy'] }])
    expect(b.events).toEqual([])
  })

  it('désabonnement du dernier listener : EventSource fermé, verrou et canal rendus', async () => {
    const { sources, openSources, bus, locks, tab } = browser()
    const live = tab()
    const first = listen(live)
    const second = listen(live)
    await flush()
    lastSource(sources).ready()
    expect(locks.held.has('context-hub-live')).toBe(true)

    first.unsubscribe()
    await flush()
    expect(openSources()).toHaveLength(1)

    second.unsubscribe()
    await flush()

    expect(openSources()).toHaveLength(0)
    expect(locks.held.has('context-hub-live')).toBe(false)
    expect(bus.size).toBe(0)
    expect(live.connected).toBe(false)
  })

  it("abandonne la demande de verrou d'un suiveur qui se désabonne", async () => {
    const { sources, openSources, bus, tab } = browser()
    const leader = track(listen(tab()))
    const follower = listen(tab())
    await flush()

    follower.unsubscribe()
    await flush()
    leader.unsubscribe()
    await flush()

    expect(sources).toHaveLength(1)
    expect(openSources()).toHaveLength(0)
    expect(bus.size).toBe(0)
  })

  it("isole les listeners : l'exception de l'un n'empêche pas les autres", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { sources, tab } = browser()
    const live = tab()
    track({
      unsubscribe: live.subscribe(() => {
        throw new Error('listener en panne')
      }),
    })
    const { events } = track(listen(live))
    await flush()
    lastSource(sources).ready()
    lastSource(sources).serverEvent('changed', JSON.stringify({ domains: ['journal'] }))

    expect(events).toEqual([{ kind: 'changed', domains: ['journal'] }])
    expect(error).toHaveBeenCalled()
  })

  it('rouvre un flux après un arrêt complet puis un nouvel abonnement', async () => {
    const { sources, openSources, tab } = browser()
    const live = tab()
    const first = listen(live)
    await flush()
    first.unsubscribe()
    await flush()

    const { events } = track(listen(live))
    await flush()
    expect(sources).toHaveLength(2)
    expect(openSources()).toHaveLength(1)
    lastSource(sources).ready()
    expect(events).toEqual([])
  })
})
