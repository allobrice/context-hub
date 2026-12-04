/**
 * Import SQLite → Postgres, de bout en bout sur un vrai Postgres : la base SQLite de test est créée
 * par les VRAIES migrations SQLite d'avant la bascule (`fixtures/sqlite-migrations`, copiées de
 * l'historique) et remplie avec le seed de démo complet (brouillons, versions, tags, workspaces avec
 * entrées, claims et participants, missions avec journal, jetons, lectures MCP).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import Database from 'better-sqlite3'
import { sql } from 'drizzle-orm'
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3'
import { migrate as migrateSqlite } from 'drizzle-orm/better-sqlite3/migrator'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEMO_NOW } from '@context-hub/domain/fixtures/now.ts'

import { hashApiToken } from '../../../application/auth/apiToken.ts'
import {
  createPostgresDatabase,
  type PostgresDatabase,
} from '../../../test/concurrency/postgresDatabase.ts'
import { BRICE, TEST_TOKEN } from '../../../test/testDatabase.ts'
import { openDatabase, type DatabaseHandle } from '../connection.ts'
import { missionEvents } from '../schema.ts'
import { PgSearchIndex } from '../search/PgSearchIndex.ts'
import { seedDemoData } from '../seed/seedDemoData.ts'
import { DrizzleContextStore } from '../stores/DrizzleContextStore.ts'
import { DrizzleUserStore } from '../stores/DrizzleUserStore.ts'
import type { Row } from './fingerprint.ts'
import { importSqlite, TargetNotEmptyError, type ImportOptions } from './importSqlite.ts'
import { fingerprintSource, hashFile, IncompatibleSourceError } from './sqliteSource.ts'
import { APP_TABLES } from './tables.ts'

const SQLITE_MIGRATIONS = join(import.meta.dirname, 'fixtures/sqlite-migrations')
const NOW = new Date(DEMO_NOW)
/** Terme présent UNIQUEMENT dans un brouillon de la source. */
const DRAFT_ONLY_TERM = 'brouillonzzunique'

let directory: string
let sourcePath: string
let sourceRows: Map<string, Row[]>
let draftContextId: string
let seeded: PostgresDatabase
let targetDatabase: PostgresDatabase
let target: DatabaseHandle

/** Lignes de toutes les tables d'une base Postgres seedée (le contenu de la base SQLite de test). */
async function rowsOf(database: DatabaseHandle): Promise<Map<string, Row[]>> {
  const rows = new Map<string, Row[]>()
  for (const table of APP_TABLES) {
    const result = await database.db.execute<Row>(sql`SELECT * FROM ${sql.identifier(table.name)}`)
    rows.set(table.name, result.rows)
  }
  return rows
}

/** Base SQLite au schéma d'avant la bascule, remplie de `rows` (booléens en 0/1 comme en prod). */
function createSqlite(path: string, rows: ReadonlyMap<string, readonly Row[]>): void {
  const database = new Database(path)
  try {
    database.pragma('journal_mode = WAL')
    database.pragma('foreign_keys = ON')
    migrateSqlite(drizzleSqlite({ client: database }), { migrationsFolder: SQLITE_MIGRATIONS })
    for (const table of APP_TABLES) {
      const names = table.columns.map((column) => `"${column.name}"`).join(', ')
      const placeholders = table.columns.map(() => '?').join(', ')
      const insert = database.prepare(
        `INSERT INTO "${table.name}" (${names}) VALUES (${placeholders})`,
      )
      for (const row of rows.get(table.name) ?? []) {
        insert.run(
          table.columns.map((column) => {
            const value = row[column.name]
            if (typeof value === 'boolean') return value ? 1 : 0
            return value ?? null
          }),
        )
      }
    }
    const draft = database
      .prepare(`SELECT context_id FROM context_drafts ORDER BY context_id LIMIT 1`)
      .pluck()
      .get()
    if (typeof draft !== 'string') throw new Error('le seed de démo devrait contenir un brouillon')
    draftContextId = draft
    database
      .prepare(`UPDATE context_drafts SET content = content || ? WHERE context_id = ?`)
      .run(` ${DRAFT_ONLY_TERM}`, draft)
  } finally {
    database.close()
  }
}

function options(overrides: Partial<ImportOptions> = {}): ImportOptions {
  return {
    from: sourcePath,
    backupDir: directory,
    dryRun: false,
    force: false,
    now: NOW,
    ...overrides,
  }
}

async function targetCounts(): Promise<number[]> {
  return Array.from((await rowsOf(target)).values(), (rows) => rows.length)
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'context-hub-import-'))
  sourcePath = join(directory, 'context-hub.db')
  seeded = await createPostgresDatabase()
  const source = await openDatabase(seeded.url)
  try {
    await seedDemoData(source.db, { now: NOW, searchIndex: new PgSearchIndex(), token: TEST_TOKEN })
    sourceRows = await rowsOf(source)
  } finally {
    await source.close()
  }
  createSqlite(sourcePath, sourceRows)
  targetDatabase = await createPostgresDatabase()
  target = await openDatabase(targetDatabase.url)
}, 120_000)

afterEach(async () => {
  await target.close()
  await targetDatabase.drop()
  await seeded.drop()
  rmSync(directory, { recursive: true, force: true })
})

describe('importSqlite', () => {
  it('la base de test couvre tous les cas : brouillons, versions, workspaces, missions, jetons', () => {
    for (const table of APP_TABLES) {
      expect(sourceRows.get(table.name)?.length ?? 0, table.name).toBeGreaterThan(0)
    }
  })

  it('importe sans perte : chaque table identique, source intacte, sauvegarde faite', async () => {
    const before = await fingerprintSource(sourcePath)
    const fileBefore = await hashFile(sourcePath)
    const report = await importSqlite(target.db, options())

    expect(report.outcome).toBe('committed')
    expect(report.tables.map((table) => table.name).sort()).toEqual(
      APP_TABLES.map((table) => table.name).sort(),
    )
    for (const table of report.tables) {
      expect(table.identical, table.name).toBe(true)
      expect(table.target.count, table.name).toBe(sourceRows.get(table.name)?.length)
    }
    expect(report.search.indexed).toBe(report.search.contexts)
    expect(report.sourceBefore).toEqual(before)
    expect(report.sourceAfter).toEqual(before)
    expect(await hashFile(sourcePath)).toBe(fileBefore)
    expect(existsSync(report.backupPath)).toBe(true)
  })

  it('après import : le jeton existant authentifie, la recherche publiée ignore les brouillons', async () => {
    await importSqlite(target.db, options())

    const user = await new DrizzleUserStore(target.db).authenticate(hashApiToken(TEST_TOKEN), NOW)
    expect(user).toMatchObject({ id: 'brice' })

    const contexts = new DrizzleContextStore(target.db, new PgSearchIndex(), { now: () => NOW })
    const search = { tags: [], collectionId: null, repo: null, limit: 10 }
    expect(await contexts.searchPublished(BRICE, { ...search, query: 'nuxt' })).not.toEqual([])
    expect(await contexts.searchPublished(BRICE, { ...search, query: DRAFT_ONLY_TERM })).toEqual([])
    const library = await contexts.search(BRICE, {
      query: DRAFT_ONLY_TERM,
      tags: [],
      collectionId: null,
      scope: null,
      status: 'all',
      sort: 'updated-desc',
      page: 1,
    })
    expect(library.page.items.map((context) => context.id)).toEqual([draftContextId])
  })

  it('recale les séquences : un nouvel événement suit le dernier identifiant importé', async () => {
    await importSqlite(target.db, options())
    const maxImported = Math.max(
      ...(sourceRows.get('mission_events') ?? []).map((row) => Number(row.id)),
    )
    const [inserted] = await target.db
      .insert(missionEvents)
      .values({
        missionId: 'm',
        missionSlug: 'm',
        missionTitle: 'M',
        at: DEMO_NOW,
        type: 'created',
      })
      .returning({ id: missionEvents.id })
    expect(inserted?.id).toBe(maxImported + 1)
  })

  it('--dry-run : tout est vérifié, rien n’est écrit', async () => {
    const report = await importSqlite(target.db, options({ dryRun: true }))
    expect(report.outcome).toBe('dry-run')
    expect(report.tables.every((table) => table.identical)).toBe(true)
    expect((await targetCounts()).every((count) => count === 0)).toBe(true)
  })

  it('refuse une base cible non vide, sauf --force qui la vide dans la même transaction', async () => {
    await importSqlite(target.db, options())
    await expect(
      importSqlite(target.db, options({ now: new Date(NOW.getTime() + 1000) })),
    ).rejects.toBeInstanceOf(TargetNotEmptyError)

    const forced = await importSqlite(
      target.db,
      options({ force: true, now: new Date(NOW.getTime() + 2000) }),
    )
    expect(forced.outcome).toBe('committed')
    expect(forced.tables.every((table) => table.identical)).toBe(true)
  })

  it('un écart à la vérification annule tout (ROLLBACK)', async () => {
    const report = await importSqlite(
      target.db,
      options({
        beforeVerify: async (tx) => {
          await tx.execute(sql`UPDATE users SET name = 'Falsifié' WHERE id = 'brice'`)
        },
      }),
    )
    expect(report.outcome).toBe('mismatch')
    expect(report.tables.filter((table) => !table.identical).map((table) => table.name)).toEqual([
      'users',
    ])
    expect((await targetCounts()).every((count) => count === 0)).toBe(true)
  })

  it('refuse une source au schéma différent, sans rien écrire', async () => {
    const database = new Database(sourcePath)
    database.exec(`ALTER TABLE users ADD COLUMN surprise text`)
    database.close()
    await expect(importSqlite(target.db, options())).rejects.toBeInstanceOf(IncompatibleSourceError)
    expect((await targetCounts()).every((count) => count === 0)).toBe(true)
  })
})
