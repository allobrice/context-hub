import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createPgliteDatabase, type PgliteDatabase } from '../../../test/pgliteDatabase.ts'
import { contexts, contextVersions, missionEvents, users } from './schema.ts'

const AT = '2026-01-01T00:00:00.000Z'

/** Message de l'erreur et de ses causes (Drizzle enveloppe l'erreur du driver). */
async function rejection(promise: PromiseLike<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const messages: string[] = []
    let current: unknown = error
    while (current instanceof Error) {
      messages.push(current.message)
      current = current.cause
    }
    return messages.join(' | ')
  }
  throw new Error('la requête aurait dû être refusée')
}

describe('triggers de défense en profondeur', () => {
  let database: PgliteDatabase

  beforeEach(async () => {
    database = await createPgliteDatabase()
    const { db } = database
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
    await db.insert(missionEvents).values({
      missionId: 'm',
      missionSlug: 'm',
      missionTitle: 'M',
      at: AT,
      type: 'created',
    })
  })

  afterEach(() => database.close())

  it('refuse de modifier ou de supprimer une version publiée', async () => {
    const { db } = database
    const where = eq(contextVersions.contextId, 'ctx')
    expect(await rejection(db.update(contextVersions).set({ content: 'x' }).where(where))).toMatch(
      /context_versions est immuable/,
    )
    expect(await rejection(db.delete(contextVersions).where(where))).toMatch(/est immuable/)
    expect(await db.select().from(contextVersions)).toHaveLength(1)
  })

  it('refuse de modifier ou de supprimer un événement de mission', async () => {
    const { db } = database
    const where = eq(missionEvents.missionId, 'm')
    expect(await rejection(db.update(missionEvents).set({ detail: 'x' }).where(where))).toMatch(
      /mission_events est append-only/,
    )
    expect(await rejection(db.delete(missionEvents).where(where))).toMatch(/append-only/)
    expect(await db.select().from(missionEvents)).toHaveLength(1)
  })
})
