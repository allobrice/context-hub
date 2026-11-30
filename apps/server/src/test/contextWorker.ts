/**
 * Worker des tests de concurrence des Contextes (`runConcurrently`) : une publication du même
 * brouillon, sur sa propre connexion, lancée en même temps que les autres workers.
 */
import { toContextId } from '@context-hub/domain/context/types.ts'
import { VersionConflictError } from '@context-hub/domain/shared/errors.ts'

import { toUserId } from '../application/viewer.ts'
import type { Db } from '../infrastructure/db/connection.ts'
import { PgSearchIndex } from '../infrastructure/db/search/PgSearchIndex.ts'
import { DrizzleContextStore } from '../infrastructure/db/stores/DrizzleContextStore.ts'
import { serveConcurrentTask } from './concurrency/serveConcurrentTask.ts'

export const CONCURRENT_CONTEXT = {
  id: 'ctx-concurrency',
  metadata: {
    slug: 'tests/concurrence',
    title: 'Concurrence',
    description: 'Publié par plusieurs sessions à la fois',
    collectionId: null,
    tags: ['concurrence'],
    exposeAsPrompt: false,
    scope: { kind: 'team', team: 'allovoisins' },
  },
  draftUpdatedAt: '2026-11-23T10:00:00.000Z',
} as const

export interface ContextTask {
  readonly session: string
  readonly at: string
}

export interface ContextTaskResult {
  readonly kind: 'publish'
  readonly outcome: 'published' | 'conflict'
}

export function isContextTaskResult(value: unknown): value is ContextTaskResult {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'publish'
}

function isContextTask(value: unknown): value is ContextTask {
  return (
    typeof value === 'object' &&
    value !== null &&
    'session' in value &&
    typeof value.session === 'string' &&
    'at' in value &&
    typeof value.at === 'string'
  )
}

async function execute(db: Db, task: ContextTask): Promise<ContextTaskResult> {
  const store = new DrizzleContextStore(db, new PgSearchIndex(), { now: () => new Date(task.at) })
  try {
    await store.publish({
      id: toContextId(CONCURRENT_CONTEXT.id),
      expectedPublishedVersion: null,
      metadata: CONCURRENT_CONTEXT.metadata,
      version: {
        number: 1,
        content: `Publié par ${task.session}`,
        note: task.session,
        authorId: toUserId('brice'),
        tokenEstimate: 3,
      },
      falsePositives: [],
      expectedDraftUpdatedAt: CONCURRENT_CONTEXT.draftUpdatedAt,
      at: new Date(task.at),
    })
    return { kind: 'publish', outcome: 'published' }
  } catch (error) {
    if (error instanceof VersionConflictError) return { kind: 'publish', outcome: 'conflict' }
    throw error
  }
}

serveConcurrentTask(isContextTask, execute)
