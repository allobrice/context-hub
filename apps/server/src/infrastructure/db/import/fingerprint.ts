/**
 * Empreinte d'une table, calculée de la même façon côté SQLite et côté Postgres : valeurs normalisées
 * selon le type de leur colonne, lignes triées par clé primaire, sha-256 du tout. Deux empreintes
 * égales = mêmes lignes, mêmes valeurs, sans perte ni conversion silencieuse.
 */
import { createHash } from 'node:crypto'

import type { ColumnSpec, TableSpec } from './tables.ts'

export type Value = string | number | boolean | null
export type Row = Readonly<Record<string, unknown>>

export interface Fingerprint {
  readonly count: number
  readonly sha256: string
}

/** Une valeur qui n'a pas le type de sa colonne arrête l'import (jamais de conversion approximative). */
export class UnexpectedValueError extends Error {
  constructor(table: string, column: string, kind: string) {
    super(`${table}.${column} : valeur inattendue pour une colonne ${kind}`)
    this.name = 'UnexpectedValueError'
  }
}

function toInteger(value: number | bigint): number | null {
  const number = Number(value)
  return Number.isSafeInteger(number) && BigInt(number) === BigInt(value) ? number : null
}

/** Valeur normalisée : `0`/`1` SQLite → booléen, `bigint` → nombre exact, texte inchangé. */
export function normalizeValue(table: string, column: ColumnSpec, value: unknown): Value {
  if (value === null || value === undefined) return null
  switch (column.kind) {
    case 'boolean':
      if (typeof value === 'boolean') return value
      if (value === 0 || value === 0n) return false
      if (value === 1 || value === 1n) return true
      break
    case 'integer':
      if (typeof value === 'number' || typeof value === 'bigint') {
        const integer = toInteger(value)
        if (integer !== null) return integer
      }
      break
    case 'text':
      if (typeof value === 'string') return value
      break
  }
  throw new UnexpectedValueError(table, column.name, column.kind)
}

/** Valeurs d'une ligne, dans l'ordre des colonnes du schéma. */
export function normalizeRow(table: TableSpec, row: Row): Value[] {
  return table.columns.map((column) => normalizeValue(table.name, column, row[column.name]))
}

function compareValues(a: Value, b: Value): number {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

/** Lignes normalisées, triées par clé primaire (ordre indépendant de la base et de sa collation). */
export function sortedRows(table: TableSpec, rows: readonly Row[]): Value[][] {
  const keyIndexes = table.primaryKey.map((name) =>
    table.columns.findIndex((column) => column.name === name),
  )
  return rows
    .map((row) => normalizeRow(table, row))
    .sort((a, b) => {
      for (const index of keyIndexes) {
        const order = compareValues(a[index] ?? null, b[index] ?? null)
        if (order !== 0) return order
      }
      return 0
    })
}

export function fingerprint(table: TableSpec, rows: readonly Row[]): Fingerprint {
  const hash = createHash('sha256')
  hash.update(JSON.stringify(table.columns.map((column) => column.name)))
  for (const values of sortedRows(table, rows)) hash.update(`\n${JSON.stringify(values)}`)
  return { count: rows.length, sha256: hash.digest('hex') }
}
