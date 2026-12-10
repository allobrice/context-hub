/**
 * Support de test : une base Postgres neuve et vide (non migrée) par appel, sur le serveur du
 * `globalSetup` (`postgresGlobalSetup.ts`), supprimée par `drop()`.
 */
import { randomUUID } from 'node:crypto'

import pg from 'pg'
import { inject } from 'vitest'

declare module 'vitest' {
  export interface ProvidedContext {
    /** URL d'un rôle autorisé à créer des bases. */
    postgresAdminUrl: string
  }
}

export interface PostgresDatabase {
  /** URL de la base créée, à passer à `openDatabase` ou à un worker. */
  readonly url: string
  readonly drop: () => Promise<void>
}

async function asAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: inject('postgresAdminUrl') })
  await client.connect()
  try {
    await client.query(statement)
  } finally {
    await client.end()
  }
}

export async function createPostgresDatabase(): Promise<PostgresDatabase> {
  // Nom généré ici (jamais d'entrée externe) : lettres, chiffres et `_` seulement.
  const name = `mnemo_test_${randomUUID().replaceAll('-', '')}`
  await asAdmin(`CREATE DATABASE ${name}`)
  const url = new URL(inject('postgresAdminUrl'))
  url.pathname = `/${name}`
  return {
    url: url.toString(),
    drop: () => asAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  }
}
