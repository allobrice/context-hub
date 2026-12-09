import { and, eq, gt, isNull, or } from 'drizzle-orm'

import type { NewApiToken, UserStore } from '../../../application/ports/UserStore.ts'
import { toUserId, type User } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { apiTokens, users } from '../schema.ts'

export class DrizzleUserStore implements UserStore {
  constructor(private readonly db: Db) {}

  authenticate(tokenHash: string, at: Date): Promise<User | null> {
    const now = isoDate(at)
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: users.id, name: users.name })
        .from(apiTokens)
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(
          and(
            eq(apiTokens.tokenHash, tokenHash),
            isNull(apiTokens.revokedAt),
            or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
            isNull(users.disabledAt),
          ),
        )
      if (!row) return null
      await tx.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.tokenHash, tokenHash))
      return { id: toUserId(row.id), name: row.name }
    })
  }

  async createToken({ userId, tokenHash, label, at, expiresAt }: NewApiToken): Promise<void> {
    await this.db.insert(apiTokens).values({
      tokenHash,
      userId,
      label,
      createdAt: isoDate(at),
      lastUsedAt: null,
      expiresAt: expiresAt ? isoDate(expiresAt) : null,
    })
  }
}
