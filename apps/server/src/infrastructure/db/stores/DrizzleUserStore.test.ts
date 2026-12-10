import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { generateApiToken, hashApiToken } from '../../../application/auth/apiToken.ts'
import { toUserId } from '../../../application/viewer.ts'
import { createTestDatabase, TEST_TOKEN, type TestDatabase } from '../../../test/testDatabase.ts'
import { apiTokens, users } from '../schema.ts'

const AT = new Date('2026-11-23T10:30:00Z')
const BEFORE = '2026-11-23T10:29:59.000Z'
const AFTER = '2026-11-23T10:30:01.000Z'

let database: TestDatabase

beforeEach(async () => {
  database = await createTestDatabase()
})

afterEach(() => database.close())

describe('DrizzleUserStore', () => {
  it('authentifie le porteur d’un jeton par son hash et note le dernier usage', async () => {
    const user = await database.users.authenticate(hashApiToken(TEST_TOKEN), AT)
    expect(user).toEqual({ id: 'brice', name: 'Brice' })
    const [row] = await database.db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashApiToken(TEST_TOKEN)))
    expect(row?.lastUsedAt).toBe(AT.toISOString())
  })

  it('refuse un jeton inconnu', async () => {
    expect(await database.users.authenticate(hashApiToken('mnemo_inconnu'), AT)).toBeNull()
  })

  it('ne stocke jamais le jeton en clair', async () => {
    const token = generateApiToken()
    await database.users.createToken({
      userId: toUserId('camille'),
      tokenHash: hashApiToken(token),
      label: 'Poste de Camille',
      at: AT,
    })
    const stored = await database.db.select().from(apiTokens)
    expect(stored.some((row) => row.tokenHash.includes(token))).toBe(false)
    expect(JSON.stringify(stored)).not.toContain(token)
    expect(await database.users.authenticate(hashApiToken(token), AT)).toMatchObject({
      id: 'camille',
    })
  })

  it('émet un jeton de portée agent, avec un identifiant public distinct du hash', async () => {
    const [row] = await database.db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashApiToken(TEST_TOKEN)))
    expect(row?.scope).toBe('agent')
    expect(row?.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(row?.expiresAt).toBeNull()
    expect(row?.revokedAt).toBeNull()
  })

  it('refuse un jeton révoqué', async () => {
    await database.db
      .update(apiTokens)
      .set({ revokedAt: BEFORE })
      .where(eq(apiTokens.tokenHash, hashApiToken(TEST_TOKEN)))
    expect(await database.users.authenticate(hashApiToken(TEST_TOKEN), AT)).toBeNull()
  })

  it('accepte un jeton jusqu’à son expiration, exclue', async () => {
    const token = generateApiToken()
    await database.users.createToken({
      userId: toUserId('brice'),
      tokenHash: hashApiToken(token),
      label: 'Expire bientôt',
      at: AT,
      expiresAt: new Date(AFTER),
    })
    expect(await database.users.authenticate(hashApiToken(token), AT)).toMatchObject({
      id: 'brice',
    })
    expect(await database.users.authenticate(hashApiToken(token), new Date(AFTER))).toBeNull()
  })

  it('ne note pas d’usage pour un jeton refusé', async () => {
    await database.db
      .update(apiTokens)
      .set({ expiresAt: BEFORE })
      .where(eq(apiTokens.tokenHash, hashApiToken(TEST_TOKEN)))
    expect(await database.users.authenticate(hashApiToken(TEST_TOKEN), AT)).toBeNull()
    const [row] = await database.db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashApiToken(TEST_TOKEN)))
    expect(row?.lastUsedAt).not.toBe(AT.toISOString())
  })

  it('refuse les jetons d’un utilisateur désactivé', async () => {
    await database.db.update(users).set({ disabledAt: BEFORE }).where(eq(users.id, 'brice'))
    expect(await database.users.authenticate(hashApiToken(TEST_TOKEN), AT)).toBeNull()
  })
})
