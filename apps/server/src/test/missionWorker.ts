/**
 * Worker des tests de concurrence des Missions (`runConcurrently`) : un `take` (par slug ou `next`),
 * le `complete` d'une mission tenue, une création avec prérequis, ou l'abandon ou le rejet d'une
 * mission par un humain, sur sa propre connexion, lancé en même temps que les autres.
 */
import {
  reviewDependencies,
  type FoundDependency,
} from '@context-hub/domain/missions/dependencies.ts'

import type { ApplyCommand } from '../application/ports/MissionStore.ts'
import { toUserId, unrestrictedViewer } from '../application/viewer.ts'
import type { Db } from '../infrastructure/db/connection.ts'
import { DrizzleMissionStore } from '../infrastructure/db/stores/DrizzleMissionStore.ts'
import { serveConcurrentTask } from './concurrency/serveConcurrentTask.ts'
import { readyMission } from './missionFixtures.ts'

const ACTIONS = ['take', 'complete', 'create', 'drop', 'reject'] as const
type MissionAction = (typeof ACTIONS)[number]

export interface MissionTask {
  /**
   * Défaut : `take`. `complete` : la session doit tenir la mission, jeton `hash-<session>`.
   * `create` : crée la mission `slug` (prête, lot et portée des fixtures) qui dépend de `dependsOn`,
   * comme `MissionService.create` (revue des prérequis, puis relecture sous verrou par le store).
   * `drop`, `reject` : action humaine sur la mission `slug`.
   */
  readonly action?: MissionAction
  readonly session: string
  /** Un slug, ou null pour `next` (sans filtre ; `take` seulement). */
  readonly slug: string | null
  /** `take` par `next` : tags exigés (défaut : aucun). */
  readonly tags?: readonly string[]
  /** `create` : slugs des prérequis. */
  readonly dependsOn?: readonly string[]
  readonly at: string
}

export interface MissionTaskResult {
  readonly kind: MissionAction
  readonly outcome: string
  readonly slug: string | null
  /** Motif du refus du domaine (transition ou règle de création), s'il y en a un. */
  readonly rejection: string | null
}

const VIEWER = unrestrictedViewer(toUserId('brice'))

function isAction(value: unknown): value is MissionAction {
  return ACTIONS.some((action) => action === value)
}

export function isMissionTaskResult(value: unknown): value is MissionTaskResult {
  return typeof value === 'object' && value !== null && 'kind' in value && isAction(value.kind)
}

function isMissionTask(value: unknown): value is MissionTask {
  return (
    typeof value === 'object' &&
    value !== null &&
    'session' in value &&
    typeof value.session === 'string' &&
    'slug' in value &&
    'at' in value &&
    typeof value.at === 'string' &&
    (!('action' in value) || isAction(value.action))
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

function slugOf(task: MissionTask): string {
  if (task.slug === null) throw new Error(`${task.action ?? 'take'} exige un slug`)
  return task.slug
}

async function apply(
  store: DrizzleMissionStore,
  task: MissionTask,
  kind: MissionAction,
  command: ApplyCommand,
): Promise<MissionTaskResult> {
  const slug = slugOf(task)
  const result = await store.apply({
    viewer: VIEWER,
    slug,
    command,
    actor:
      kind === 'complete'
        ? { kind: 'session', session: sessionOf(task) }
        : { kind: 'human', userId: 'brice' },
    tokenHash: `hash-${task.session}`,
    at: new Date(task.at),
  })
  return {
    kind,
    outcome: result.kind,
    slug,
    rejection: result.kind === 'refused' ? result.error.rejection : null,
  }
}

/**
 * Création avec prérequis, comme le service : revue sur les prérequis lus, puis création qui les
 * relit sous verrou ; changés entre-temps (`prerequisites-changed`), ils sont revus à nouveau (un
 * prérequis disparu ou fermé donne une violation, comme la MissionRuleError du service).
 */
async function create(store: DrizzleMissionStore, task: MissionTask): Promise<MissionTaskResult> {
  const slug = slugOf(task)
  const dependsOn = task.dependsOn ?? []
  const { mission, event } = readyMission(slug, {}, new Date(task.at))
  const review = (found: readonly FoundDependency[]) =>
    reviewDependencies(dependsOn, mission.origin.batchId, mission.scope, found)
  const found = await store.dependencies(VIEWER, dependsOn)
  const before = review(found)
  if (before.length > 0) {
    return { kind: 'create', outcome: 'rule', slug, rejection: before[0] ?? null }
  }
  const result = await store.create(mission, event, found)
  const after = result.kind === 'prerequisites-changed' ? review(result.found) : []
  return { kind: 'create', outcome: result.kind, slug, rejection: after[0] ?? null }
}

async function take(store: DrizzleMissionStore, task: MissionTask): Promise<MissionTaskResult> {
  const result = await store.take({
    viewer: VIEWER,
    target:
      task.slug === null ? { next: { tags: task.tags ?? [], repo: null } } : { slug: task.slug },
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

async function execute(db: Db, task: MissionTask): Promise<MissionTaskResult> {
  const store = new DrizzleMissionStore(db)
  switch (task.action ?? 'take') {
    case 'take':
      return take(store, task)
    case 'complete':
      return apply(store, task, 'complete', {
        type: 'complete',
        result: { summary: 'Fait.', deliverables: [], metrics: [], acceptanceMet: true },
      })
    case 'create':
      return create(store, task)
    case 'drop':
      return apply(store, task, 'drop', { type: 'drop', reason: 'Abandonnée.' })
    case 'reject':
      return apply(store, task, 'reject', { type: 'reject', reason: null })
  }
}

serveConcurrentTask(isMissionTask, execute)
