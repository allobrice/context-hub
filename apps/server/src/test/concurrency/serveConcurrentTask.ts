/**
 * Côté worker de `runConcurrently` : ouvre SA connexion à la base partagée, se déclare prêt, attend
 * le signal de départ commun, exécute la tâche et rend son résultat (ou l'erreur).
 */
import { parentPort, workerData } from 'node:worker_threads'

import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import type { Db } from '../../infrastructure/db/connection.ts'
import * as schema from '../../infrastructure/db/schema.ts'
import type { WorkerEnvelope, WorkerFailure } from './runConcurrently.ts'

function isEnvelope<TTask>(
  value: unknown,
  isTask: (task: unknown) => task is TTask,
): value is WorkerEnvelope<TTask> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'databaseUrl' in value &&
    typeof value.databaseUrl === 'string' &&
    'barrier' in value &&
    value.barrier instanceof SharedArrayBuffer &&
    'task' in value &&
    isTask(value.task)
  )
}

async function serve<TTask, TResult>(
  envelope: WorkerEnvelope<TTask>,
  execute: (db: Db, task: TTask) => Promise<TResult>,
): Promise<TResult> {
  // Une seule connexion, ouverte AVANT la barrière : au départ, toutes les transactions partent.
  const pool = new pg.Pool({ connectionString: envelope.databaseUrl, max: 1 })
  try {
    ;(await pool.connect()).release()
    const flags = new Int32Array(envelope.barrier)
    Atomics.add(flags, 0, 1)
    Atomics.wait(flags, 1, 0)
    return await execute(drizzle({ client: pool, schema }), envelope.task)
  } finally {
    await pool.end()
  }
}

/** À appeler au niveau du module du worker. */
export function serveConcurrentTask<TTask, TResult>(
  isTask: (task: unknown) => task is TTask,
  execute: (db: Db, task: TTask) => Promise<TResult>,
): void {
  const port = parentPort
  if (port === null || !isEnvelope(workerData, isTask)) return
  serve(workerData, execute).then(
    (result) => {
      port.postMessage(result)
    },
    (error: unknown) => {
      const failure: WorkerFailure = {
        kind: 'error',
        message: error instanceof Error ? error.message : 'inconnue',
      }
      port.postMessage(failure)
    },
  )
}
