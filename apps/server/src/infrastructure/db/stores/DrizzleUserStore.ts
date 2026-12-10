import { and, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm'
import { z } from 'zod'

import type {
  GitHubLogin,
  MembershipCheck,
  NewApiToken,
  StoredRepoAccess,
  UserAccount,
  UserStore,
} from '../../../application/ports/UserStore.ts'
import { toUserId, type User, type UserId } from '../../../application/viewer.ts'
import { repoKey } from '@context-hub/domain/access/repoAccess.ts'

import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { apiTokens, userRepos, users } from '../schema.ts'

const OwnersSchema = z.array(z.string())

const accountColumns = {
  id: users.id,
  name: users.name,
  githubId: users.githubId,
  disabledAt: users.disabledAt,
}

function toAccount(row: {
  id: string
  name: string
  githubId: number | null
  disabledAt: string | null
}): UserAccount {
  return {
    user: { id: toUserId(row.id), name: row.name },
    githubId: row.githubId,
    disabled: row.disabledAt !== null,
  }
}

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

  async find(userId: UserId): Promise<UserAccount | null> {
    const [row] = await this.db.select(accountColumns).from(users).where(eq(users.id, userId))
    return row ? toAccount(row) : null
  }

  async findByGitHubId(githubId: number): Promise<UserAccount | null> {
    const [row] = await this.db
      .select(accountColumns)
      .from(users)
      .where(eq(users.githubId, githubId))
    return row ? toAccount(row) : null
  }

  recordGitHubLogin(
    userId: UserId,
    { identity, refreshTokenEnc, at }: GitHubLogin,
    linkExisting: boolean,
  ): Promise<boolean> {
    const github = {
      githubId: identity.id,
      githubLogin: identity.login,
      githubRefreshTokenEnc: refreshTokenEnc,
      membershipCheckedAt: isoDate(at),
      disabledAt: null,
    }
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ githubId: users.githubId })
        .from(users)
        .where(eq(users.id, userId))
        .for('update')
      if (existing === undefined) {
        await tx
          .insert(users)
          .values({ id: userId, name: identity.name || identity.login, ...github })
        return true
      }
      const sameIdentity = existing.githubId === identity.id
      if (!sameIdentity && (existing.githubId !== null || !linkExisting)) return false
      await tx.update(users).set(github).where(eq(users.id, userId))
      return true
    })
  }

  async listMembershipChecks(before: Date): Promise<readonly MembershipCheck[]> {
    const rows = await this.db
      .select({ id: users.id, refreshTokenEnc: users.githubRefreshTokenEnc })
      .from(users)
      .where(
        and(
          isNotNull(users.githubId),
          isNotNull(users.githubRefreshTokenEnc),
          isNull(users.disabledAt),
          or(isNull(users.membershipCheckedAt), lt(users.membershipCheckedAt, isoDate(before))),
        ),
      )
    return rows.flatMap((row) =>
      row.refreshTokenEnc === null
        ? []
        : [{ userId: toUserId(row.id), refreshTokenEnc: row.refreshTokenEnc }],
    )
  }

  async recordRepoAccess(
    userId: UserId,
    access: { readonly owners: readonly string[]; readonly repos: readonly string[] },
    at: Date,
  ): Promise<void> {
    const owners = [...new Set(access.owners.map(repoKey))].sort()
    const repos = [...new Set(access.repos.map(repoKey))]
    await this.db.transaction(async (tx) => {
      await tx.delete(userRepos).where(eq(userRepos.userId, userId))
      if (repos.length > 0) {
        await tx.insert(userRepos).values(repos.map((repo) => ({ userId, repo })))
      }
      await tx
        .update(users)
        .set({ repoOwners: JSON.stringify(owners), reposCheckedAt: isoDate(at) })
        .where(eq(users.id, userId))
    })
  }

  async findRepoAccess(userId: UserId): Promise<StoredRepoAccess> {
    const [row] = await this.db
      .select({ owners: users.repoOwners, checkedAt: users.reposCheckedAt })
      .from(users)
      .where(eq(users.id, userId))
    if (row === undefined) return { owners: [], repos: [], checkedAt: null }
    const repos = await this.db
      .select({ repo: userRepos.repo })
      .from(userRepos)
      .where(eq(userRepos.userId, userId))
    return {
      owners: OwnersSchema.parse(JSON.parse(row.owners)),
      repos: repos.map((entry) => entry.repo),
      checkedAt: row.checkedAt === null ? null : new Date(row.checkedAt),
    }
  }

  async recordMembership(userId: UserId, refreshTokenEnc: string | null, at: Date): Promise<void> {
    await this.db
      .update(users)
      .set({ githubRefreshTokenEnc: refreshTokenEnc, membershipCheckedAt: isoDate(at) })
      .where(eq(users.id, userId))
  }

  async disable(userId: UserId, at: Date): Promise<void> {
    await this.db
      .update(users)
      .set({ disabledAt: isoDate(at), githubRefreshTokenEnc: null })
      .where(eq(users.id, userId))
  }
}
