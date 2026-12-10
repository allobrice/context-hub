/**
 * Montée de version 0004 → 0005 sur une base qui a déjà des données : les jetons existants deviennent
 * des jetons `agent` sans expiration, chacun avec son identifiant public, et restent valides.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PGlite } from '@electric-sql/pglite'
import { unaccent } from '@electric-sql/pglite/contrib/unaccent'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { hashApiToken } from '../../application/auth/apiToken.ts'
import { MIGRATIONS_FOLDER } from './connection.ts'
import * as schema from './schema.ts'
import { DrizzleUserStore } from './stores/DrizzleUserStore.ts'

const journalSchema = z.looseObject({
  entries: z.array(z.looseObject({ idx: z.number(), tag: z.string() })),
})

let client: PGlite | undefined
let folder: string | undefined

afterEach(async () => {
  await client?.close()
  if (folder) await rm(folder, { recursive: true, force: true })
})

/** Copie des migrations arrêtée à `lastIdx` (journal tronqué). */
async function migrationsUpTo(lastIdx: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mnemo-migrations-'))
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true })
  const path = join(dir, 'meta', '_journal.json')
  const journal = journalSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx)
  await writeFile(path, JSON.stringify(journal))
  return dir
}

describe('migration 0005_auth_sessions', () => {
  it('conserve les jetons existants, en portée agent et sans expiration', async () => {
    folder = await migrationsUpTo(4)
    client = await PGlite.create({ extensions: { unaccent } })
    const db = drizzle({ client, schema })
    await migrate(db, { migrationsFolder: folder })
    await client.exec(`
      INSERT INTO users (id, name) VALUES ('brice', 'Brice'), ('camille', 'Camille');
      INSERT INTO api_tokens (token_hash, user_id, label, created_at)
        VALUES ('${hashApiToken('mnemo_a')}', 'brice', 'A', '2026-01-01T00:00:00.000Z'),
               ('${hashApiToken('mnemo_b')}', 'camille', 'B', '2026-01-01T00:00:00.000Z');
    `)

    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })

    const rows = await db.select().from(schema.apiTokens)
    expect(rows.map((row) => row.scope)).toEqual(['agent', 'agent'])
    expect(rows.every((row) => row.expiresAt === null && row.revokedAt === null)).toBe(true)
    expect(new Set(rows.map((row) => row.id)).size).toBe(2)
    const store = new DrizzleUserStore(db)
    expect(await store.authenticate(hashApiToken('mnemo_a'), new Date())).toMatchObject({
      id: 'brice',
    })
    const sessions = await db.select().from(schema.uiSessions)
    expect(sessions).toEqual([])
  })

  it('refuse une portée de jeton inconnue', async () => {
    client = await PGlite.create({ extensions: { unaccent } })
    const db = drizzle({ client, schema })
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })
    await client.exec(`INSERT INTO users (id, name) VALUES ('brice', 'Brice')`)
    await expect(
      client.exec(
        `INSERT INTO api_tokens (token_hash, user_id, label, scope, created_at)
         VALUES ('h', 'brice', 'X', 'admin', '2026-01-01T00:00:00.000Z')`,
      ),
    ).rejects.toThrow(/api_tokens_scope_check/)
  })
})
