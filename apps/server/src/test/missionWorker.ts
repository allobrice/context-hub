/**
 * Worker des tests de concurrence des Missions (`runConcurrently`) : un `take` (par slug ou `next`),
 * ou le `complete` d'une mission tenue, sur sa propre connexion, lancé en même temps que les autres.
 */
import { toUserId } from '../application/viewer.ts'
import type { Db } from '../infrastructure/db/connection.ts'
import { DrizzleMissionStore } from '../infrastructure/db/stores/DrizzleMissionStore.ts'
import { serveConcurrentTask } from './concurrency/serveConcurrentTask.ts'

export interface MissionTask {
  /** Défaut : `take`. `complete` : la session doit tenir la mission, jeton `hash-<session>`. */
  readonly action?: 'take' | 'complete'
  readonly session: string
  /** Un slug, ou null pour `next` (sans filtre ; `take` seulement). */
  readonly slug: string | null
  readonly at: string
}

export interface MissionTaskResult {
  readonly kind: 'take' | 'complete'
  readonly outcome: string
  readonly slug: string | null
  /** Motif du refus du domaine, s'il y en a un. */
  readonly rejection: string | null
}

export function isMissionTaskResult(value: unknown): value is MissionTaskResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value.kind === 'take' || value.kind === 'complete')
  )
}

function isMissionTask(value: unknown): value is MissionTask {
  return (
    typeof value === 'object' &&
    value !== null &&
    'session' in value &&
    typeof value.session === 'string' &&
    'slug' in value &&
    'at' in value &&
    typeof value.at === 'string'
  )
}

function sessionOf(task: MissionTask) {
  return {
    userId: 'brice',
    userName: 'Brice',
    sessionLabel: task.session,
    repo: 'allovoisins/front',
  }
}

async function complete(store: DrizzleMissionStore, task: MissionTask): Promise<MissionTaskResult> {
  if (task.slug === null) throw new Error('complete exige un slug')
  const result = await store.apply({
    viewer: { userId: toUserId('brice') },
    slug: task.slug,
    command: {
      type: 'complete',
      result: { summary: 'Fait.', deliverables: [], metrics: [], acceptanceMet: true },
    },
    actor: { kind: 'session', session: sessionOf(task) },
    tokenHash: `hash-${task.session}`,
    at: new Date(task.at),
  })
  return {
    kind: 'complete',
    outcome: result.kind,
    slug: task.slug,
    rejection: result.kind === 'refused' ? result.error.rejection : null,
  }
}

async function execute(db: Db, task: MissionTask): Promise<MissionTaskResult> {
  const store = new DrizzleMissionStore(db)
  if (task.action === 'complete') return complete(store, task)
  const result = await store.take({
    viewer: { userId: toUserId('brice') },
    target: task.slug === null ? { next: { tags: [], repo: null } } : { slug: task.slug },
    session: sessionOf(task),
    tokenHash: `hash-${task.session}`,
    at: new Date(task.at),
  })
  return {
    kind: 'take',
    outcome: result.kind,
    slug: result.kind === 'taken' ? result.mission.slug : null,
    rejection: result.kind === 'refused' ? result.error.rejection : null,
  }
}

serveConcurrentTask(isMissionTask, execute)
