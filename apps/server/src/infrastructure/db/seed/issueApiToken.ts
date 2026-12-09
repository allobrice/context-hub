import { eq } from 'drizzle-orm'

import { generateApiToken, hashApiToken } from '../../../application/auth/apiToken.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { apiTokens, users } from '../schema.ts'

export interface IssueApiTokenOptions {
  readonly userId: string
  readonly label: string
  readonly now: Date
  /** Jeton imposé (tests) ; sinon un jeton aléatoire est généré. */
  readonly token?: string
  /** Fin de validité ; absent ou null : sans expiration. */
  readonly expiresAt?: Date | null
}

/**
 * Émet un nouveau jeton d'API (portée `agent`) pour un utilisateur existant, sans toucher aux jetons
 * déjà émis. Seul le hash est stocké : le jeton renvoyé n'est affiché qu'une fois. `null` si
 * l'utilisateur n'existe pas.
 */
export async function issueApiToken(
  db: Db,
  { userId, label, now, token, expiresAt }: IssueApiTokenOptions,
): Promise<{ token: string } | null> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId))
  if (user === undefined) return null
  const issued = token ?? generateApiToken()
  await db.insert(apiTokens).values({
    tokenHash: hashApiToken(issued),
    userId,
    label,
    createdAt: isoDate(now),
    lastUsedAt: null,
    expiresAt: expiresAt ? isoDate(expiresAt) : null,
  })
  return { token: issued }
}
