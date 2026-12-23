/**
 * Tables de l'application telles que les décrit le schéma Drizzle : colonnes typées, clé primaire,
 * ordre d'insertion compatible avec les clés étrangères. Source de vérité de l'import SQLite.
 */
import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'

import * as schema from '../schema.ts'

/** Type d'une colonne, pour normaliser ses valeurs (SQLite stocke les booléens en 0/1). */
export type ColumnKind = 'text' | 'integer' | 'boolean'

export interface ColumnSpec {
  readonly name: string
  readonly kind: ColumnKind
}

export interface TableSpec {
  readonly name: string
  /** Colonnes dans l'ordre du schéma. */
  readonly columns: readonly ColumnSpec[]
  /** Colonnes de la clé primaire, dans l'ordre de la clé. */
  readonly primaryKey: readonly string[]
  /** Colonne d'identité (séquence à recaler après l'import), s'il y en a une. */
  readonly identity: string | null
  /** Tables référencées par une clé étrangère. */
  readonly references: readonly string[]
}

const COLUMN_KINDS: Readonly<Record<string, ColumnKind>> = {
  PgText: 'text',
  PgInteger: 'integer',
  PgBigInt53: 'integer',
  PgBoolean: 'boolean',
}

function isPgTable(value: unknown): value is PgTable {
  return is(value, PgTable)
}

/**
 * Colonnes nées après la bascule vers Postgres : absentes de toute base SQLite, laissées à leur
 * valeur par défaut à l'import (identifiant de jeton généré, portée `agent`, le reste à null).
 */
const POSTGRES_ONLY_COLUMNS: ReadonlySet<string> = new Set([
  'users.github_id',
  'users.github_login',
  'users.github_refresh_token_enc',
  'users.membership_checked_at',
  'users.disabled_at',
  'users.repo_owners',
  'users.repos_checked_at',
  'api_tokens.id',
  'api_tokens.scope',
  'api_tokens.expires_at',
  'api_tokens.revoked_at',
  'missions.batched_at',
  'workspace_entries.reply_to',
  'workspaces.notify_webhook_encrypted',
])

function specOf(table: PgTable): TableSpec {
  const config = getTableConfig(table)
  const imported = config.columns.filter(
    (column) => !POSTGRES_ONLY_COLUMNS.has(`${config.name}.${column.name}`),
  )
  const columns = imported.map((column) => {
    const kind = COLUMN_KINDS[column.columnType]
    if (kind === undefined) {
      throw new Error(
        `${config.name}.${column.name} : type ${column.columnType} non géré par l'import`,
      )
    }
    return { name: column.name, kind }
  })
  const compositeKey = config.primaryKeys[0]?.columns.map((column) => column.name)
  const primaryKey =
    compositeKey ?? config.columns.filter((column) => column.primary).map((column) => column.name)
  const identity =
    config.columns.find((column) => column.generatedIdentity !== undefined)?.name ?? null
  const references = config.foreignKeys
    .map((foreignKey) => getTableConfig(foreignKey.reference().foreignTable).name)
    .filter((name) => name !== config.name)
  return { name: config.name, columns, primaryKey, identity, references: [...new Set(references)] }
}

/** Ordre topologique : chaque table après celles qu'elle référence. */
function insertionOrder(specs: readonly TableSpec[]): TableSpec[] {
  const byName = new Map(specs.map((spec) => [spec.name, spec]))
  const ordered: TableSpec[] = []
  const visiting = new Set<string>()
  const done = new Set<string>()
  const visit = (spec: TableSpec): void => {
    if (done.has(spec.name)) return
    if (visiting.has(spec.name)) throw new Error(`Cycle de clés étrangères via ${spec.name}`)
    visiting.add(spec.name)
    for (const reference of spec.references) {
      const target = byName.get(reference)
      if (target !== undefined) visit(target)
    }
    visiting.delete(spec.name)
    done.add(spec.name)
    ordered.push(spec)
  }
  for (const spec of [...specs].sort((a, b) => a.name.localeCompare(b.name))) visit(spec)
  return ordered
}

/**
 * Tables nées après la bascule vers Postgres : absentes de toute base SQLite, donc vides après un
 * import (et vidées avec les missions par `TRUNCATE … CASCADE`).
 */
const POSTGRES_ONLY_TABLES: ReadonlySet<string> = new Set([
  'mission_dependencies',
  'ui_sessions',
  'user_repos',
])

/** Les tables du schéma présentes dans une base SQLite, dans un ordre d'insertion sûr. */
export const APP_TABLES: readonly TableSpec[] = insertionOrder(
  Object.values(schema)
    .filter(isPgTable)
    .map(specOf)
    .filter((spec) => !POSTGRES_ONLY_TABLES.has(spec.name)),
)
