import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'

import type * as schema from './schema.ts'

export type Schema = typeof schema

/**
 * Base Postgres ou transaction en cours, quel que soit le driver : `node-postgres` au runtime,
 * PGlite dans les tests unitaires. Une transaction Drizzle est elle-même une `PgDatabase`.
 */
export type Db = PgDatabase<PgQueryResultHKT, Schema>
