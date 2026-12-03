import { LiveDomainSchema, type LiveDomain } from '@context-hub/domain/live/events.ts'

import type { LiveEvent, LiveUpdates } from '../../application/ports/LiveUpdates.ts'
import { notifyAll } from './listeners.ts'

/** Nom du verrou Web Locks et du `BroadcastChannel` partagés par les onglets de l'origine. */
const SHARED_NAME = 'context-hub-live'

/** Délai avant de rouvrir un flux que le navigateur a abandonné (réponse HTTP en erreur). */
const RETRY_MS = 5_000

/** `EventSource.CLOSED` (la constante globale n'existe pas hors navigateur). */
const EVENT_SOURCE_CLOSED = 2

export interface SharedLiveUpdatesDeps {
  readonly eventSource?: (url: string) => EventSource
  readonly channel?: (name: string) => BroadcastChannel
  /** Absent : globaux du navigateur ; `undefined` explicite : repli sans partage entre onglets. */
  readonly locks?: LockManager | undefined
}

export interface SharedLiveUpdatesOptions {
  readonly url: string
  readonly deps?: SharedLiveUpdatesDeps
}

/** Messages du canal entre onglets : le meneur relaie événements et état de connexion. */
type ChannelMessage =
  | { readonly type: 'hello' }
  | { readonly type: 'connected'; readonly value: boolean }
  | { readonly type: 'event'; readonly event: LiveEvent }

interface StreamHandlers {
  readonly event: (event: LiveEvent) => void
  readonly connected: (value: boolean) => void
}

/**
 * Flux `/api/events` partagé par tous les onglets : un onglet meneur, élu par le verrou
 * `context-hub-live`, ouvre seul l'`EventSource` et relaie ce qu'il reçoit aux autres par le
 * `BroadcastChannel` du même nom (en HTTP/1.1, un flux par onglet épuiserait les 6 connexions par
 * origine). Sans Web Locks ni `BroadcastChannel`, chaque onglet ouvre son propre flux.
 * Le flux s'ouvre au premier abonné et se ferme (verrou rendu) après le dernier.
 */
export function createSharedLiveUpdates({ url, deps = {} }: SharedLiveUpdatesOptions): LiveUpdates {
  const openSource = deps.eventSource ?? defaultEventSource()
  const openChannel = deps.channel ?? defaultChannel()
  const locks = 'locks' in deps ? deps.locks : defaultLocks()

  const listeners = new Set<(event: LiveEvent) => void>()
  const connectedListeners = new Set<() => void>()
  let connected = false
  let stopSession: (() => void) | null = null

  const setConnected = (value: boolean) => {
    if (connected === value) return
    connected = value
    notifyAll(connectedListeners, undefined)
  }
  const deliver = (event: LiveEvent) => {
    notifyAll(listeners, event)
  }

  const start = (): (() => void) => {
    if (openSource === undefined) return () => undefined
    if (locks === undefined || openChannel === undefined) {
      const stream = openStream(url, openSource, { event: deliver, connected: setConnected }, false)
      return () => {
        stream.close()
        setConnected(false)
      }
    }
    return startShared(openChannel(SHARED_NAME), locks, (handlers, takeover) =>
      openStream(url, openSource, handlers, takeover),
    )
  }

  /** Session partagée : meneur si le verrou est libre, sinon suiveur en attente du verrou. */
  const startShared = (
    channel: BroadcastChannel,
    lockManager: LockManager,
    stream: (handlers: StreamHandlers, takeover: boolean) => { close(): void },
  ): (() => void) => {
    let stopped = false
    let leader = false
    let current: { close(): void } | null = null
    let releaseLock: (() => void) | null = null
    const abort = new AbortController()

    const post = (message: ChannelMessage) => {
      if (!stopped) channel.postMessage(message)
    }
    const leaderHandlers: StreamHandlers = {
      event: (event) => {
        deliver(event)
        post({ type: 'event', event })
      },
      connected: (value) => {
        setConnected(value)
        post({ type: 'connected', value })
      },
    }

    const onMessage = (message: MessageEvent) => {
      const data = readChannelMessage(message.data)
      if (data === null) return
      if (leader) {
        // Un onglet arrivé après le `ready` demande l'état courant.
        if (data.type === 'hello') post({ type: 'connected', value: connected })
        return
      }
      if (data.type === 'connected') setConnected(data.value)
      else if (data.type === 'event') deliver(data.event)
    }
    channel.addEventListener('message', onMessage)

    /** Tient le verrou par une promesse qui ne se résout qu'à l'arrêt de la session. */
    const lead = (takeover: boolean) =>
      new Promise<void>((resolve) => {
        if (stopped) {
          resolve()
          return
        }
        leader = true
        releaseLock = resolve
        // L'état relayé par l'ancien meneur n'est plus vrai tant que le nouveau flux n'est pas prêt.
        if (takeover) leaderHandlers.connected(false)
        current = stream(leaderHandlers, takeover)
      })

    lockManager
      .request(SHARED_NAME, { ifAvailable: true }, async (lock) => {
        if (lock !== null) {
          await lead(false)
          return
        }
        if (stopped) return
        post({ type: 'hello' })
        // Le meneur parti, ce suiveur prend le relais : des événements ont pu être manqués.
        await lockManager.request(SHARED_NAME, { signal: abort.signal }, () => lead(true))
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          console.error('[live] verrou context-hub-live indisponible', error)
        }
      })

    return () => {
      if (leader) post({ type: 'connected', value: false })
      stopped = true
      abort.abort()
      current?.close()
      releaseLock?.()
      channel.removeEventListener('message', onMessage)
      channel.close()
      setConnected(false)
    }
  }

  return {
    subscribe(listener) {
      // Une entrée par abonnement : le même listener abonné deux fois reçoit deux désabonnements.
      const entry = (event: LiveEvent) => {
        listener(event)
      }
      listeners.add(entry)
      stopSession ??= start()
      return () => {
        if (!listeners.delete(entry) || listeners.size > 0 || stopSession === null) return
        const stop = stopSession
        stopSession = null
        stop()
      }
    },
    get connected() {
      return connected
    },
    onConnectedChange(listener) {
      const entry = () => {
        listener()
      }
      connectedListeners.add(entry)
      return () => {
        connectedListeners.delete(entry)
      }
    },
  }
}

/**
 * Ouvre l'`EventSource` : `ready` → connecté, `error` → déconnecté. Un `ready` qui suit un `ready`
 * antérieur (reconnexion) ou une reprise de meneur émet `resync`, des événements ayant pu être
 * manqués ; le tout premier `ready` n'en émet pas. Un flux fermé par le navigateur est rouvert.
 */
function openStream(
  url: string,
  open: (url: string) => EventSource,
  handlers: StreamHandlers,
  takeover: boolean,
): { close(): void } {
  let closed = false
  let source: EventSource | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let resyncOnReady = takeover

  const connect = () => {
    if (closed) return
    const opened = open(url)
    source = opened
    opened.addEventListener('ready', () => {
      handlers.connected(true)
      if (resyncOnReady) handlers.event({ kind: 'resync' })
      resyncOnReady = true
    })
    opened.addEventListener('changed', (message) => {
      const event = readChanged(message)
      if (event !== null) handlers.event(event)
    })
    opened.addEventListener('resync', () => {
      handlers.event({ kind: 'resync' })
    })
    opened.addEventListener('error', () => {
      handlers.connected(false)
      if (opened.readyState !== EVENT_SOURCE_CLOSED || closed) return
      opened.close()
      retry = setTimeout(connect, RETRY_MS)
    })
  }
  connect()

  return {
    close() {
      closed = true
      clearTimeout(retry)
      source?.close()
    },
  }
}

/** `changed` du serveur, lu avec tolérance (voir `toChanged`) ; illisible → null (ignoré). */
function readChanged(message: Event): LiveEvent | null {
  if (!(message instanceof MessageEvent)) return null
  const data: unknown = message.data
  if (typeof data !== 'string') return null
  let payload: unknown
  try {
    payload = JSON.parse(data)
  } catch {
    return null
  }
  return toChanged(payload)
}

/**
 * Lecture tolérante d'un `changed` : un onglet resté ouvert pendant une mise à jour du serveur doit
 * continuer d'invalider ce qu'il connaît. Champs en trop acceptés, domaines inconnus écartés ;
 * l'événement n'est ignoré que s'il ne reste aucun domaine connu. Le serveur, lui, émet selon le
 * schéma strict `LiveChangedSchema`.
 */
function toChanged(payload: unknown): LiveEvent | null {
  if (!isRecord(payload) || !Array.isArray(payload.domains)) return null
  const domains = new Set<LiveDomain>()
  for (const value of payload.domains) {
    const parsed = LiveDomainSchema.safeParse(value)
    if (parsed.success) domains.add(parsed.data)
  }
  return domains.size === 0 ? null : { kind: 'changed', domains: [...domains] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Message du canal, revalidé : un autre onglet peut tourner sur une version antérieure du code. */
function readChannelMessage(data: unknown): ChannelMessage | null {
  if (!isRecord(data)) return null
  switch (data.type) {
    case 'hello':
      return { type: 'hello' }
    case 'connected':
      return typeof data.value === 'boolean' ? { type: 'connected', value: data.value } : null
    case 'event': {
      const event = readLiveEvent(data.event)
      return event === null ? null : { type: 'event', event }
    }
    default:
      return null
  }
}

function readLiveEvent(value: unknown): LiveEvent | null {
  if (!isRecord(value)) return null
  if (value.kind === 'resync') return { kind: 'resync' }
  return value.kind === 'changed' ? toChanged({ domains: value.domains }) : null
}

function defaultEventSource(): ((url: string) => EventSource) | undefined {
  return 'EventSource' in globalThis ? (url) => new EventSource(url) : undefined
}

function defaultChannel(): ((name: string) => BroadcastChannel) | undefined {
  return 'BroadcastChannel' in globalThis ? (name) => new BroadcastChannel(name) : undefined
}

function defaultLocks(): LockManager | undefined {
  return typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : undefined
}
