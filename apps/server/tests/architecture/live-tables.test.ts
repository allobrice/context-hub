/**
 * Garde-fou : toute écriture committée sur une table métier émet une notification Postgres
 * (`context_hub_changes`, charge utile = nom de la table), sauf la présence (heartbeat, renouvellement).
 * Chaque table de `schema.ts` est surveillée (`LIVE_TABLES`) ou exclue (`UNWATCHED_TABLES`).
 */
import { describe, expect, it } from 'vitest'

import {
  LIVE_CHANNEL,
  LIVE_TABLES,
  UNWATCHED_TABLES,
} from '../../src/infrastructure/events/liveTables.ts'
import { createPgliteDatabase } from '../../src/test/pgliteDatabase.ts'
import { createTestDatabase } from '../../src/test/testDatabase.ts'

describe('tables surveillées', () => {
  it('chaque table est surveillée ou exclue, jamais les deux', async () => {
    const { client, close } = await createPgliteDatabase()
    try {
      const result = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
      )
      const actual = result.rows.map((row) => row.tablename)
      const watched = Object.keys(LIVE_TABLES)
      expect(watched.filter((table) => UNWATCHED_TABLES.some((name) => name === table))).toEqual([])
      expect([...watched, ...UNWATCHED_TABLES].sort()).toEqual(actual.sort())
    } finally {
      await close()
    }
  })

  it('chaque table surveillée a ses triggers, les autres aucun', async () => {
    const { client, close } = await createPgliteDatabase()
    try {
      const result = await client.query<{ tab: string }>(
        `SELECT DISTINCT c.relname AS tab FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE NOT t.tgisinternal AND p.proname = 'context_hub_notify_change'`,
      )
      expect(result.rows.map((row) => row.tab).sort()).toEqual(Object.keys(LIVE_TABLES).sort())
    } finally {
      await close()
    }
  })
})

describe('notifications', () => {
  async function withListener(
    run: (
      sql: (query: string) => Promise<unknown>,
      collect: () => Promise<string[]>,
    ) => Promise<void>,
  ): Promise<void> {
    const database = await createTestDatabase()
    const received: string[] = []
    const unlisten = await database.client.listen(LIVE_CHANNEL, (payload) => {
      received.push(payload)
    })
    try {
      await run(
        (query) => database.client.exec(query),
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 50))
          return received.splice(0)
        },
      )
    } finally {
      await unlisten()
      await database.close()
    }
  }

  const insertCollection = `INSERT INTO collections (id, name, description, position) VALUES ('c1', 'C1', '', 90)`

  it('une notification au commit, aucune sur rollback', async () => {
    await withListener(async (sql, collect) => {
      await sql(`BEGIN; ${insertCollection}; ROLLBACK;`)
      expect(await collect()).toEqual([])
      await sql(insertCollection)
      expect(await collect()).toEqual(['collections'])
    })
  })

  it('une seule notification pour un UPDATE multi-lignes', async () => {
    await withListener(async (sql, collect) => {
      await sql(`UPDATE tags SET last_used_at = '2026-01-01T00:00:00.000Z'`)
      expect(await collect()).toEqual(['tags'])
    })
  })

  const presence = [
    {
      table: 'workspace_participants',
      ignored: `last_seen_at = '2099-01-01T00:00:00.000Z', cursor = cursor + 1, repo = repo`,
      relevant: `repo = 'autre'`,
    },
    {
      table: 'workspace_claims',
      ignored: `expires_at = '2099-01-01T00:00:00.000Z'`,
      relevant: `area = 'autre'`,
    },
    {
      table: 'missions',
      ignored: `claim_expires_at = '2099-01-01T00:00:00.000Z'`,
      relevant: `title = 'autre'`,
    },
  ] as const

  for (const { table, ignored, relevant } of presence) {
    it(`${table} : la présence est ignorée, le reste notifie`, async () => {
      await withListener(async (sql, collect) => {
        await sql(`UPDATE ${table} SET ${ignored}`)
        expect(await collect()).toEqual([])
        await sql(`UPDATE ${table} SET ${relevant}`)
        expect(await collect()).toEqual([table])
      })
    })
  }

  // Copie d'une entrée existante (colonnes cohérentes) au `seq` suivant de son workspace.
  const copyEntry = (where: string, kind: string, replyTo: string) =>
    `INSERT INTO workspace_entries (workspace_id, seq, kind, body, files, author_user_id,
       author_session_label, author_repo, system_source, redactions, suspicious, reply_to, created_at)
     SELECT e.workspace_id, (SELECT max(w.seq) + 1 FROM workspace_entries w WHERE w.workspace_id = e.workspace_id), ${kind}, e.body, e.files, e.author_user_id,
       e.author_session_label, e.author_repo, e.system_source, e.redactions, e.suspicious, ${replyTo},
       e.created_at
     FROM workspace_entries e WHERE ${where} LIMIT 1`

  it('workspace_entries : une note ne signale que le journal, une question ou une réponse aussi « questions »', async () => {
    await withListener(async (sql, collect) => {
      await sql(copyEntry(`e.kind = 'note' AND e.reply_to IS NULL`, `e.kind`, 'NULL'))
      expect(await collect()).toEqual(['workspace_entries'])
      await sql(copyEntry(`e.kind = 'question'`, `e.kind`, 'NULL'))
      expect((await collect()).sort()).toEqual(['workspace_entries', 'workspace_questions'])
      const questionOfSameWorkspace = `(SELECT q.seq FROM workspace_entries q
        WHERE q.workspace_id = e.workspace_id AND q.kind = 'question' ORDER BY q.seq LIMIT 1)`
      await sql(
        copyEntry(
          `e.kind = 'note' AND e.reply_to IS NULL AND EXISTS (SELECT 1 FROM workspace_entries q
            WHERE q.workspace_id = e.workspace_id AND q.kind = 'question')`,
          `'decision'`,
          questionOfSameWorkspace,
        ),
      )
      expect((await collect()).sort()).toEqual(['workspace_entries', 'workspace_questions'])
    })
  })

  it('missions.status notifie', async () => {
    await withListener(async (sql, collect) => {
      await sql(`UPDATE missions SET status = 'dropped'`)
      expect(await collect()).toEqual(['missions'])
    })
  })
})
