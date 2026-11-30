/**
 * Support de test : Postgres en processus (PGlite, avec `unaccent`), une base vide par appel, comme
 * `:memory:` avec SQLite.
 *
 * Démarrer une instance PGlite coûte cher (WASM), surtout quand les workers Vitest le font en même
 * temps. D'où :
 * - les migrations ne sont appliquées qu'une fois pour toute la suite (`pgliteGlobalSetup.ts`) ;
 * - chaque fichier de test garde un pool d'instances : `createPgliteDatabase()` prend une instance
 *   libre et vide toutes ses tables (`TRUNCATE … RESTART IDENTITY`), `close()` la rend au pool. Deux
 *   bases ouvertes en même temps sont deux instances distinctes.
 *
 * PGlite n'a qu'UNE connexion : les requêtes s'exécutent l'une après l'autre. Les tests de
 * concurrence tournent donc sur un vrai Postgres (`src/test/concurrency/`).
 */
import { readFile } from 'node:fs/promises'

import { PGlite } from '@electric-sql/pglite'
import { unaccent } from '@electric-sql/pglite/contrib/unaccent'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { inject } from 'vitest'

import type { Db } from '../infrastructure/db/pg/database.ts'
import { MIGRATIONS_FOLDER } from '../infrastructure/db/pg/migrationsFolder.ts'
import * as schema from '../infrastructure/db/pg/schema.ts'

export interface PgliteDatabase {
  readonly db: Db
  readonly close: () => Promise<void>
}

const extensions = { unaccent }

/** Répertoire de données d'une base PGlite neuve et migrée. */
export async function migratedDataDir(): Promise<Blob> {
  const client = await PGlite.create({ extensions })
  await migrate(drizzle({ client, schema }), { migrationsFolder: MIGRATIONS_FOLDER })
  const dataDir = await client.dumpDataDir('none')
  await client.close()
  return dataDir
}

let dataDir: Promise<Blob> | undefined

async function loadMigratedDataDir(): Promise<Blob> {
  return new Blob([await readFile(inject('pgliteDataDir'))])
}

interface PooledInstance {
  readonly client: PGlite
  /** `TRUNCATE` de toutes les tables de l'application. */
  readonly reset: string
}

const idle: PooledInstance[] = []

async function startInstance(): Promise<PooledInstance> {
  dataDir ??= loadMigratedDataDir()
  const client = await PGlite.create({ extensions, loadDataDir: await dataDir })
  const { rows } = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  )
  const tables = rows.map((row) => `"${row.tablename}"`).join(', ')
  return { client, reset: `TRUNCATE ${tables} RESTART IDENTITY CASCADE` }
}

/** Base Postgres migrée et vide. */
export async function createPgliteDatabase(): Promise<PgliteDatabase> {
  const instance = idle.pop() ?? (await startInstance())
  await instance.client.exec(instance.reset)
  let released = false
  return {
    db: drizzle({ client: instance.client, schema }),
    close: () => {
      if (!released) idle.push(instance)
      released = true
      return Promise.resolve()
    },
  }
}
