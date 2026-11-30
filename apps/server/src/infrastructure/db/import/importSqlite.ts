/**
 * Import d'une base SQLite de Context Hub dans Postgres, sans perte :
 * 1. empreinte du fichier source, puis sauvegarde horodatée (`backup()`), seule base lue ensuite ;
 * 2. contrôles de la source (intégrité, clés étrangères, schéma identique) ;
 * 3. UNE transaction Postgres : refus d'une base non vide (sauf `force`, qui la vide dans la même
 *    transaction), insertion de toutes les tables, séquences recalées, index plein texte reconstruit ;
 * 4. vérification AVANT le COMMIT : nombre de lignes et empreinte de chaque table identiques des deux
 *    côtés ; au moindre écart, ou en `dryRun`, ROLLBACK ;
 * 5. empreinte du fichier source recalculée : il n'a pas bougé.
 *
 * Le rapport ne contient que des noms de tables, des nombres et des empreintes : jamais une valeur.
 */
import { sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

import type { Schema } from '../connection.ts'
import { PgSearchIndex } from '../search/PgSearchIndex.ts'
import { reindexAll } from '../stores/contextRecords.ts'
import { fingerprint, normalizeRow, type Fingerprint, type Row } from './fingerprint.ts'
import {
  backupSqlite,
  fingerprintSource,
  readSqlite,
  type SourceFingerprint,
} from './sqliteSource.ts'
import { APP_TABLES, type TableSpec } from './tables.ts'

type Target = NodePgDatabase<Schema>
type Transaction = Parameters<Parameters<Target['transaction']>[0]>[0]

/** Table de l'index plein texte : dérivée des données, reconstruite plutôt que copiée. */
const SEARCH_TABLE = 'context_search'
/** Postgres accepte au plus 65 535 paramètres par requête. */
const MAX_PARAMETERS = 60_000

export interface ImportOptions {
  /** Base SQLite source (jamais modifiée). */
  readonly from: string
  /** Dossier de la sauvegarde horodatée. */
  readonly backupDir: string
  /** Tout faire et tout vérifier, puis ROLLBACK. */
  readonly dryRun: boolean
  /** Vider une base cible non vide (dans la transaction de l'import). */
  readonly force: boolean
  readonly now: Date
  /** Appelé dès que la sauvegarde existe (son chemin reste connu même si l'import échoue ensuite). */
  readonly onBackup?: (path: string) => void
  /** Point d'injection des tests : altère la cible avant la vérification. */
  readonly beforeVerify?: (tx: Transaction) => Promise<void>
}

export interface TableReport {
  readonly name: string
  readonly source: Fingerprint
  readonly target: Fingerprint
  readonly identical: boolean
}

export type ImportOutcome = 'committed' | 'dry-run' | 'mismatch'

export interface ImportReport {
  readonly backupPath: string
  /** Empreintes du fichier source (et de son WAL) avant et après l'import : égales attendues. */
  readonly sourceBefore: SourceFingerprint
  readonly sourceAfter: SourceFingerprint
  readonly tables: readonly TableReport[]
  /** Contextes importés et documents de l'index plein texte reconstruit (égaux attendus). */
  readonly search: { readonly contexts: number; readonly indexed: number }
  readonly outcome: ImportOutcome
}

/** La base cible contient déjà des données et `force` n'est pas demandé. */
export class TargetNotEmptyError extends Error {
  constructor(readonly tables: readonly string[]) {
    super(
      `La base Postgres n'est pas vide (${tables.join(', ')}) : import refusé. ` +
        'Utiliser --force pour la vider (dans la transaction de l’import).',
    )
    this.name = 'TargetNotEmptyError'
  }
}

/** Interrompt la transaction (ROLLBACK) en remontant le rapport. */
class Rollback extends Error {
  constructor(readonly report: Omit<ImportReport, 'sourceAfter'>) {
    super('rollback')
  }
}

function tableName(table: TableSpec): ReturnType<typeof sql.identifier> {
  return sql.identifier(table.name)
}

async function nonEmptyTables(tx: Transaction): Promise<string[]> {
  const nonEmpty: string[] = []
  for (const table of APP_TABLES) {
    const { rows } = await tx.execute<{ present: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM ${tableName(table)}) AS present`,
    )
    if (rows[0]?.present === true) nonEmpty.push(table.name)
  }
  return nonEmpty
}

async function truncateAll(tx: Transaction): Promise<void> {
  const tables = [...APP_TABLES.map(tableName), sql.identifier(SEARCH_TABLE)]
  await tx.execute(sql`TRUNCATE ${sql.join(tables, sql`, `)} RESTART IDENTITY CASCADE`)
}

async function insertRows(tx: Transaction, table: TableSpec, rows: readonly Row[]): Promise<void> {
  const columns = sql.join(
    table.columns.map((column) => sql.identifier(column.name)),
    sql`, `,
  )
  const batchSize = Math.max(1, Math.floor(MAX_PARAMETERS / table.columns.length))
  for (let start = 0; start < rows.length; start += batchSize) {
    const values = rows.slice(start, start + batchSize).map(
      (row) =>
        sql`(${sql.join(
          normalizeRow(table, row).map((value) => sql`${value}`),
          sql`, `,
        )})`,
    )
    await tx.execute(
      sql`INSERT INTO ${tableName(table)} (${columns}) VALUES ${sql.join(values, sql`, `)}`,
    )
  }
}

/** Prochaine valeur des colonnes d'identité : après le plus grand identifiant importé. */
async function resetIdentity(tx: Transaction, table: TableSpec): Promise<void> {
  if (table.identity === null) return
  const column = sql.identifier(table.identity)
  await tx.execute(sql`
    SELECT setval(
      pg_get_serial_sequence(${table.name}, ${table.identity}),
      (SELECT coalesce(max(${column}), 0) + 1 FROM ${tableName(table)}),
      false
    )`)
}

async function targetFingerprint(tx: Transaction, table: TableSpec): Promise<Fingerprint> {
  const { rows } = await tx.execute<Row>(sql`SELECT * FROM ${tableName(table)}`)
  return fingerprint(table, rows)
}

async function countRows(tx: Transaction, table: string): Promise<number> {
  const { rows } = await tx.execute<{ total: number }>(
    sql`SELECT count(*)::int AS total FROM ${sql.identifier(table)}`,
  )
  return rows[0]?.total ?? 0
}

/**
 * @throws TargetNotEmptyError, IncompatibleSourceError, UnexpectedValueError, ou l'erreur Postgres
 * d'une insertion : dans tous les cas, rien n'a été écrit dans la cible.
 */
export async function importSqlite(target: Target, options: ImportOptions): Promise<ImportReport> {
  const sourceBefore = await fingerprintSource(options.from)
  const backupPath = await backupSqlite(options.from, options.backupDir, options.now)
  options.onBackup?.(backupPath)
  const source = readSqlite(backupPath, APP_TABLES)
  const sourceFingerprints = new Map(
    APP_TABLES.map((table) => [table.name, fingerprint(table, source.get(table.name) ?? [])]),
  )

  let result: Omit<ImportReport, 'sourceAfter'>
  try {
    result = await target.transaction(async (tx) => {
      const nonEmpty = await nonEmptyTables(tx)
      if (nonEmpty.length > 0) {
        if (!options.force) throw new TargetNotEmptyError(nonEmpty)
        await truncateAll(tx)
      }
      for (const table of APP_TABLES) {
        await insertRows(tx, table, source.get(table.name) ?? [])
        await resetIdentity(tx, table)
      }
      await reindexAll(tx, new PgSearchIndex())
      await options.beforeVerify?.(tx)

      const tables: TableReport[] = []
      for (const table of APP_TABLES) {
        const sourceFingerprint = sourceFingerprints.get(table.name) ?? fingerprint(table, [])
        const targetFingerprintValue = await targetFingerprint(tx, table)
        tables.push({
          name: table.name,
          source: sourceFingerprint,
          target: targetFingerprintValue,
          identical:
            sourceFingerprint.count === targetFingerprintValue.count &&
            sourceFingerprint.sha256 === targetFingerprintValue.sha256,
        })
      }
      const search = {
        contexts: await countRows(tx, 'contexts'),
        indexed: await countRows(tx, SEARCH_TABLE),
      }
      const verified =
        tables.every((table) => table.identical) && search.contexts === search.indexed
      const report = { backupPath, sourceBefore, tables, search }
      if (!verified) throw new Rollback({ ...report, outcome: 'mismatch' })
      if (options.dryRun) throw new Rollback({ ...report, outcome: 'dry-run' })
      return { ...report, outcome: 'committed' }
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
    result = error.report
  }
  return { ...result, sourceAfter: await fingerprintSource(options.from) }
}
