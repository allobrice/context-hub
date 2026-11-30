/**
 * Garde-fou : une version publiée est immuable (SPEC §2). Aucun code serveur ne fait d'UPDATE sur
 * `context_versions` ; les triggers de la migration `immutability` l'interdisent aussi en base.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { contexts, contextVersions, users } from '../../src/infrastructure/db/schema.ts'
import { createPgliteDatabase } from '../../src/test/pgliteDatabase.ts'

const ROOT = join(import.meta.dirname, '../..')
const AT = '2026-11-25T10:00:00.000Z'

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : []
  })
}

/** Message de l'erreur Postgres, que Drizzle enveloppe dans `cause`. */
async function databaseFailure(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined
    return cause instanceof Error ? cause.message : String(error)
  }
  return 'aucune erreur'
}

const VERSION_UPDATE = /\.update\(\s*contextVersions\s*\)|UPDATE\s+[`"]?context_versions/i

describe('context_versions', () => {
  it('n’est jamais mis à jour par le code serveur', () => {
    const offenders = sourceFiles(join(ROOT, 'src'))
      .filter((file) => VERSION_UPDATE.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })

  it('est protégé par des triggers dans les migrations', () => {
    const migrations = readdirSync(join(ROOT, 'drizzle')).filter((name) => name.endsWith('.sql'))
    const source = migrations
      .map((name) => readFileSync(join(ROOT, 'drizzle', name), 'utf8'))
      .join('\n')
    expect(source).toMatch(/RETURNS trigger LANGUAGE plpgsql AS \$\$\s*BEGIN\s*RAISE EXCEPTION/)
    expect(source).toMatch(/BEFORE UPDATE ON "context_versions"/)
    expect(source).toMatch(/BEFORE DELETE ON "context_versions"/)
  })

  it('refuse UPDATE et DELETE en base (triggers)', async () => {
    const { db, close } = await createPgliteDatabase()
    try {
      await db.insert(users).values({ id: 'brice', name: 'Brice' })
      await db.insert(contexts).values({
        id: 'ctx',
        slug: 'ctx',
        title: 'Ctx',
        titleSortKey: 'ctx',
        description: '',
        scopeKind: 'team',
        scopeValue: 'all',
        status: 'published',
        authorId: 'brice',
        createdAt: AT,
        updatedAt: AT,
      })
      await db.insert(contextVersions).values({
        contextId: 'ctx',
        number: 1,
        content: 'v1',
        note: '',
        authorId: 'brice',
        createdAt: AT,
        tokenEstimate: 1,
      })
      expect(
        await databaseFailure(db.execute(sql`UPDATE context_versions SET content = 'x'`)),
      ).toMatch(/immuable/)
      expect(await databaseFailure(db.execute(sql`DELETE FROM context_versions`))).toMatch(
        /immuable/,
      )
    } finally {
      await close()
    }
  })
})
