import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm'

import type {
  NewUiSession,
  UiSessionRecord,
  UiSessionStore,
} from '../../../application/ports/UiSessionStore.ts'
import { toUserId, type UserId } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { uiSessions, users } from '../schema.ts'

export class DrizzleUiSessionStore implements UiSessionStore {
  constructor(private readonly db: Db) {}

  async create(session: NewUiSession): Promise<void> {
    await this.db.insert(uiSessions).values({
      idHash: session.idHash,
      userId: session.userId,
      csrfToken: session.csrfToken,
      createdAt: isoDate(session.at),
      lastSeenAt: isoDate(session.at),
      idleExpiresAt: isoDate(session.idleExpiresAt),
      absoluteExpiresAt: isoDate(session.absoluteExpiresAt),
      userAgent: session.userAgent,
      ip: session.ip,
    })
  }

  async find(idHash: string, at: Date): Promise<UiSessionRecord | null> {
    const now = isoDate(at)
    const [row] = await this.db
      .select({
        userId: users.id,
        name: users.name,
        csrfToken: uiSessions.csrfToken,
        lastSeenAt: uiSessions.lastSeenAt,
        absoluteExpiresAt: uiSessions.absoluteExpiresAt,
      })
      .from(uiSessions)
      .innerJoin(users, eq(users.id, uiSessions.userId))
      .where(
        and(
          eq(uiSessions.idHash, idHash),
          gt(uiSessions.idleExpiresAt, now),
          gt(uiSessions.absoluteExpiresAt, now),
          isNull(users.disabledAt),
        ),
      )
    if (!row) return null
    return {
      user: { id: toUserId(row.userId), name: row.name },
      csrfToken: row.csrfToken,
      lastSeenAt: new Date(row.lastSeenAt),
      absoluteExpiresAt: new Date(row.absoluteExpiresAt),
    }
  }

  async touch(idHash: string, at: Date, idleExpiresAt: Date): Promise<void> {
    await this.db
      .update(uiSessions)
      .set({ lastSeenAt: isoDate(at), idleExpiresAt: isoDate(idleExpiresAt) })
      .where(eq(uiSessions.idHash, idHash))
  }

  async delete(idHash: string): Promise<void> {
    await this.db.delete(uiSessions).where(eq(uiSessions.idHash, idHash))
  }

  async deleteForUser(userId: UserId): Promise<number> {
    const deleted = await this.db
      .delete(uiSessions)
      .where(eq(uiSessions.userId, userId))
      .returning({ idHash: uiSessions.idHash })
    return deleted.length
  }

  async deleteExpired(at: Date): Promise<number> {
    const now = isoDate(at)
    const deleted = await this.db
      .delete(uiSessions)
      .where(or(lte(uiSessions.idleExpiresAt, now), lte(uiSessions.absoluteExpiresAt, now)))
      .returning({ idHash: uiSessions.idHash })
    return deleted.length
  }

  async deleteForUncheckedUsers(checkedBefore: Date): Promise<number> {
    const unchecked = this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          isNotNull(users.githubId),
          or(
            isNull(users.membershipCheckedAt),
            lt(users.membershipCheckedAt, isoDate(checkedBefore)),
          ),
        ),
      )
    const deleted = await this.db
      .delete(uiSessions)
      .where(inArray(uiSessions.userId, unchecked))
      .returning({ idHash: uiSessions.idHash })
    return deleted.length
  }
}
