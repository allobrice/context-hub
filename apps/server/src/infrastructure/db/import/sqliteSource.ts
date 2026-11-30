/**
 * Source de l'import : une base SQLite de Context Hub. Le fichier d'origine n'est JAMAIS modifié : il
 * n'est ouvert qu'en lecture seule, le temps d'en faire une sauvegarde cohérente (API `backup()` de
 * SQLite, qui intègre le WAL) ; toutes les lectures se font ensuite sur cette sauvegarde.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

import Database from 'better-sqlite3'

import type { Row } from './fingerprint.ts'
import type { TableSpec } from './tables.ts'

/** Tables SQLite propres au moteur ou aux migrations, absentes du schéma Postgres. */
function isEngineTable(name: string): boolean {
  return (
    name.startsWith('sqlite_') ||
    name === '__drizzle_migrations' ||
    name === 'context_search' ||
    name.startsWith('context_search_')
  )
}

/** sha-256 d'un fichier, lu en flux (lecture seule). */
export function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => {
        resolve(hash.digest('hex'))
      })
  })
}

/**
 * Empreintes de la base : le fichier (comparable à `sha256sum`) et le contenu de son journal WAL.
 * Ouvrir une base WAL, même en lecture seule, fait créer par SQLite un `-wal` et un `-shm` VIDES s'ils
 * n'existent pas (fonctionnement normal du moteur) : un WAL vide compte donc comme absent. Un lecteur
 * n'écrit jamais dans le WAL ; le `-shm` (index partagé, reconstructible) n'est pas comparé.
 */
export interface SourceFingerprint {
  readonly file: string
  /** null : pas de WAL, ou WAL vide. */
  readonly wal: string | null
}

export async function fingerprintSource(path: string): Promise<SourceFingerprint> {
  const wal = `${path}-wal`
  const hasWal = existsSync(wal) && statSync(wal).size > 0
  return { file: await hashFile(path), wal: hasWal ? await hashFile(wal) : null }
}

export function sameSource(a: SourceFingerprint, b: SourceFingerprint): boolean {
  return a.file === b.file && a.wal === b.wal
}

/** Horodatage utilisable dans un nom de fichier (`2026-11-30T14-05-09Z`). */
function fileTimestamp(at: Date): string {
  return `${at.toISOString().slice(0, 19).replaceAll(':', '-')}Z`
}

/**
 * Sauvegarde horodatée de `source` dans `directory`, par l'API `backup()` (jamais une copie de
 * fichier : la base est en WAL). Le fichier d'origine est ouvert en lecture seule.
 * @returns le chemin de la sauvegarde
 */
export async function backupSqlite(source: string, directory: string, at: Date): Promise<string> {
  const target = join(directory, `context-hub.backup-${fileTimestamp(at)}.db`)
  if (existsSync(target)) throw new Error(`La sauvegarde ${target} existe déjà`)
  const database = new Database(source, { readonly: true, fileMustExist: true })
  try {
    await database.backup(target)
  } finally {
    database.close()
  }
  return target
}

export class IncompatibleSourceError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Base SQLite incompatible :\n- ${problems.join('\n- ')}`)
    this.name = 'IncompatibleSourceError'
  }
}

/** Résultat d'un PRAGMA (typé `unknown` par better-sqlite3) vu comme une liste. */
function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function columnNames(database: Database.Database, table: string): string[] {
  const rows = listOf(database.pragma(`table_info("${table.replaceAll('"', '""')}")`))
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'name' in row && typeof row.name === 'string'
      ? [row.name]
      : [],
  )
}

/** Intégrité, clés étrangères et schéma identique à celui de Postgres (tables et colonnes). */
function checkSource(database: Database.Database, tables: readonly TableSpec[]): void {
  const problems: string[] = []
  const integrity: unknown = database.pragma('integrity_check', { simple: true })
  if (integrity !== 'ok') problems.push(`PRAGMA integrity_check : ${String(integrity)}`)
  const foreignKeys = listOf(database.pragma('foreign_key_check'))
  if (foreignKeys.length > 0) {
    problems.push(`PRAGMA foreign_key_check : ${String(foreignKeys.length)} violation(s)`)
  }
  const sourceTables = new Set(
    database
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .pluck()
      .all()
      .filter((name): name is string => typeof name === 'string' && !isEngineTable(name)),
  )
  for (const table of tables) {
    if (!sourceTables.has(table.name)) {
      problems.push(`table ${table.name} absente`)
      continue
    }
    sourceTables.delete(table.name)
    const actual = new Set(columnNames(database, table.name))
    const expected = table.columns.map((column) => column.name)
    const missing = expected.filter((name) => !actual.has(name))
    const extra = [...actual].filter((name) => !expected.includes(name))
    if (missing.length > 0) problems.push(`${table.name} : colonnes absentes ${missing.join(', ')}`)
    if (extra.length > 0) problems.push(`${table.name} : colonnes inconnues ${extra.join(', ')}`)
  }
  for (const unknown of sourceTables) problems.push(`table inconnue ${unknown}`)
  if (problems.length > 0) throw new IncompatibleSourceError(problems)
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null
}

/**
 * Lit toutes les tables de l'application dans `path` (la sauvegarde), après les contrôles. Les
 * entiers sont lus en `bigint` : aucune perte de précision silencieuse.
 * @throws IncompatibleSourceError
 */
export function readSqlite(path: string, tables: readonly TableSpec[]): Map<string, Row[]> {
  const database = new Database(path, { readonly: true, fileMustExist: true })
  try {
    checkSource(database, tables)
    return new Map(
      tables.map((table) => {
        const rows: unknown[] = database
          .prepare(`SELECT * FROM "${table.name.replaceAll('"', '""')}"`)
          .safeIntegers(true)
          .all()
        return [table.name, rows.filter(isRow)]
      }),
    )
  } finally {
    database.close()
  }
}
