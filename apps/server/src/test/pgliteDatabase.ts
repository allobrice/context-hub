/**
 * Support de test : Postgres en processus (PGlite, avec `unaccent`), une base vide par appel, comme
 * `:memory:` avec SQLite.
 *
 * Démarrer une instance PGlite coûte cher (WASM), surtout quand les workers Vitest le font en même
 * temps. D'où :
 * - les migrations ne sont appliquées qu'une fois pour toute la suite (`pgliteGlobalSetup.ts`) ;
 * - chaque fichier de test garde un pool d'instances : `createPgliteDatabase()` prend une instance
 *   libre et vide toutes ses tables (`TRUNCATE … RESTART IDENTITY`), `close()` la rend au pool. Deux
 *   bases ouvertes en même temps sont deux instances distinctes ;
 * - un jeu de données (`Fixture`, ex. le seed de démo) n'est construit qu'une fois par instance : il est
 *   copié dans un schéma à part, puis recopié dans `public` aux appels suivants de même clé.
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

import { MIGRATIONS_FOLDER, type Db } from '../infrastructure/db/connection.ts'
import * as schema from '../infrastructure/db/schema.ts'

/** Requêtes SQL émises depuis `captureQueries()`, jusqu'à `stop()`. */
export interface QueryCapture {
  readonly queries: readonly string[]
  stop(): void
}

declare module 'vitest' {
  export interface ProvidedContext {
    /** Fichier du répertoire de données migré, déposé par `pgliteGlobalSetup.ts`. */
    pgliteDataDir: string
  }
}

export interface PgliteDatabase {
  readonly db: Db
  /** Client PGlite brut (ex. `listen`). */
  readonly client: PGlite
  /** Enregistre le SQL émis par Drizzle (nombre de requêtes, colonnes lues). */
  readonly captureQueries: () => QueryCapture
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
  /** Tables de l'application (schéma `public`). */
  readonly tables: readonly string[]
  /** Colonnes d'identité, dont la séquence est recalée après une restauration. */
  readonly identities: readonly { readonly table: string; readonly column: string }[]
  /** Instantanés des données (clé du jeu de données → schéma qui en garde une copie). */
  readonly snapshots: Map<string, string>
}

/** Jeu de données construit une fois par instance, puis restauré depuis un instantané. */
export interface Fixture {
  /** Identifie le jeu de données : deux appels de même clé doivent produire les mêmes lignes. */
  readonly key: string
  readonly build: (db: Db) => Promise<void>
}

const idle: PooledInstance[] = []

/** Identifiant SQL entre guillemets : noms lus dans le catalogue ou générés ici. */
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`

async function startInstance(): Promise<PooledInstance> {
  dataDir ??= loadMigratedDataDir()
  const client = await PGlite.create({ extensions, loadDataDir: await dataDir })
  const tables = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  )
  const identities = await client.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND is_identity = 'YES'`,
  )
  return {
    client,
    tables: tables.rows.map((row) => row.tablename),
    identities: identities.rows.map((row) => ({ table: row.table_name, column: row.column_name })),
    snapshots: new Map(),
  }
}

function truncateAll(instance: PooledInstance): Promise<unknown> {
  const tables = instance.tables.map((table) => `public.${quoted(table)}`).join(', ')
  return instance.client.exec(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`)
}

async function snapshot(instance: PooledInstance, key: string): Promise<void> {
  const schemaName = `fixture_${String(instance.snapshots.size + 1)}`
  const copies = instance.tables.map(
    (table) => `CREATE TABLE ${schemaName}.${quoted(table)} AS TABLE public.${quoted(table)};`,
  )
  await instance.client.exec(`CREATE SCHEMA ${schemaName}; ${copies.join(' ')}`)
  instance.snapshots.set(key, schemaName)
}

/** Recopie l'instantané (sans clés étrangères ni triggers pendant la copie), puis recale les identités. */
async function restore(instance: PooledInstance, schemaName: string): Promise<void> {
  const copies = instance.tables.map(
    (table) => `INSERT INTO public.${quoted(table)} SELECT * FROM ${schemaName}.${quoted(table)};`,
  )
  const sequences = instance.identities.map(
    ({ table, column }) =>
      `SELECT setval(pg_get_serial_sequence('public.${quoted(table)}', '${column}'),
         coalesce((SELECT max(${quoted(column)}) FROM public.${quoted(table)}), 0) + 1, false);`,
  )
  await instance.client.exec(
    `SET session_replication_role = replica; ${copies.join(' ')}
     SET session_replication_role = DEFAULT; ${sequences.join(' ')}`,
  )
}

/** Base Postgres migrée : vide, ou remplie par `fixture` (construite une fois, puis restaurée). */
export async function createPgliteDatabase(fixture?: Fixture): Promise<PgliteDatabase> {
  const instance = idle.pop() ?? (await startInstance())
  await truncateAll(instance)
  let released = false
  const captures = new Set<string[]>()
  const logger = {
    logQuery: (query: string) => {
      for (const queries of captures) queries.push(query)
    },
  }
  const db = drizzle({ client: instance.client, schema, logger })
  if (fixture) {
    const saved = instance.snapshots.get(fixture.key)
    if (saved === undefined) {
      await fixture.build(db)
      await snapshot(instance, fixture.key)
    } else {
      await restore(instance, saved)
    }
  }
  return {
    db,
    client: instance.client,
    captureQueries: () => {
      const queries: string[] = []
      captures.add(queries)
      return { queries, stop: () => captures.delete(queries) }
    },
    close: () => {
      if (!released) idle.push(instance)
      released = true
      return Promise.resolve()
    },
  }
}
