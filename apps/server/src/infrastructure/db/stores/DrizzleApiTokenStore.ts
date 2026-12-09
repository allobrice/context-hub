import { and, desc, eq, isNull } from 'drizzle-orm'

import type { ApiToken } from '@context-hub/domain/tokens/apiTokens.ts'

import type { ApiTokenStore } from '../../../application/ports/ApiTokenStore.ts'
import type { NewApiToken } from '../../../application/ports/UserStore.ts'
import type { UserId } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { apiTokens } from '../schema.ts'

/** Colonnes publiques : jamais `token_hash`. */
const publicColumns = {
  id: apiTokens.id,
  label: apiTokens.label,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
  expiresAt: apiTokens.expiresAt,
  revokedAt: apiTokens.revokedAt,
}

export class DrizzleApiTokenStore implements ApiTokenStore {
  constructor(private readonly db: Db) {}

  async issue({ userId, tokenHash, label, at, expiresAt }: NewApiToken): Promise<ApiToken> {
    const [row] = await this.db
      .insert(apiTokens)
      .values({
        tokenHash,
        userId,
        label,
        createdAt: isoDate(at),
        lastUsedAt: null,
        expiresAt: expiresAt ? isoDate(expiresAt) : null,
      })
      .returning(publicColumns)
    if (row === undefined) throw new Error('Jeton non enregistré')
    return row
  }

  listForUser(userId: UserId): Promise<readonly ApiToken[]> {
    return this.db
      .select(publicColumns)
      .from(apiTokens)
      .where(eq(apiTokens.userId, userId))
      .orderBy(desc(apiTokens.createdAt), apiTokens.id)
  }

  async revoke(userId: UserId, id: string, at: Date): Promise<ApiToken | null> {
    const owned = and(eq(apiTokens.id, id), eq(apiTokens.userId, userId))
    await this.db
      .update(apiTokens)
      .set({ revokedAt: isoDate(at) })
      .where(and(owned, isNull(apiTokens.revokedAt)))
    const [row] = await this.db.select(publicColumns).from(apiTokens).where(owned)
    return row ?? null
  }
}
