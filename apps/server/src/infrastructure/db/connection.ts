import { fileURLToPath } from 'node:url'

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import pg from 'pg'

import * as schema from './schema.ts'
import type { ContextSearchIndex } from './search/ContextSearchIndex.ts'
import { PgSearchIndex } from './search/PgSearchIndex.ts'
import { reindexAll } from './stores/contextRecords.ts'

export type Schema = typeof schema

/**
 * Base Postgres ou transaction en cours, quel que soit le driver : `node-postgres` au runtime,
 * PGlite dans les tests unitaires. Une transaction Drizzle est elle-même une `PgDatabase`.
 */
export type Db = PgDatabase<PgQueryResultHKT, Schema>

/** Migrations Drizzle : baseline générée, puis migrations custom (plein texte, triggers). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../drizzle', import.meta.url))

/** Clé du verrou consultatif qui sérialise les migrations de deux processus démarrés ensemble. */
const MIGRATION_LOCK_KEY = 4_242_001

export interface DatabaseHandle {
  /** Base `node-postgres` : utilisable partout où `Db` est attendu. */
  readonly db: NodePgDatabase<Schema>
  readonly close: () => Promise<void>
}

export interface OpenDatabaseOptions {
  readonly searchIndex?: ContextSearchIndex
  /** Erreur d'une connexion inactive du pool (ex. Postgres redémarré) : sans elle, le processus s'arrête. */
  readonly onPoolError?: (error: Error) => void
}

/** Reconstruit l'index plein texte s'il est vide (base importée, index recréé par une migration). */
export async function rebuildSearchIndexIfEmpty(
  db: Db,
  searchIndex: ContextSearchIndex,
): Promise<void> {
  if (await searchIndex.isEmpty(db)) await reindexAll(db, searchIndex)
}

async function migrateUnderLock(pool: pg.Pool, db: NodePgDatabase<Schema>): Promise<void> {
  const lock = await pool.connect()
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined)
    lock.release()
  }
}

/**
 * Ouvre un pool sur `databaseUrl`, applique les migrations et reconstruit l'index plein texte s'il
 * est vide.
 */
export async function openDatabase(
  databaseUrl: string,
  { searchIndex = new PgSearchIndex(), onPoolError }: OpenDatabaseOptions = {},
): Promise<DatabaseHandle> {
  const pool = new pg.Pool({ connectionString: databaseUrl })
  pool.on('error', (error) => onPoolError?.(error))
  try {
    const db = drizzle({ client: pool, schema })
    await migrateUnderLock(pool, db)
    await rebuildSearchIndexIfEmpty(db, searchIndex)
    return { db, close: () => pool.end() }
  } catch (error) {
    await pool.end()
    throw error
  }
}
