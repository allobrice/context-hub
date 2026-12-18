/**
 * Workspaces sur Postgres (Drizzle). Toute écriture qui touche au journal, aux claims ou aux
 * participants commence par verrouiller la ligne `workspaces` (`SELECT … FOR UPDATE`) : deux
 * connexions (processus, workers) ne peuvent donc pas lire le même `next_seq` ni le même état des
 * claims ; la seconde attend puis lit l'état écrit par la première.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { leaseUntil } from '@mnemo/domain/sessions/lease.ts'
import { isSameSession, type SessionRef } from '@mnemo/domain/sessions/session.ts'
import { LIVING_STATUSES, PURGEABLE_STATUSES } from '@mnemo/domain/missions/purge.ts'
import { canDeleteWorkspace } from '@mnemo/domain/workspaces/delete.ts'
import { claimsOverlap } from '@mnemo/domain/workspaces/claims.ts'
import {
  ENTRY_KINDS,
  type Claim,
  type EntryAuthor,
  type EntryCounts,
  type EntryKind,
  type Participant,
  type Workspace,
  type WorkspaceEntry,
  type WorkspaceMember,
} from '@mnemo/domain/workspaces/types.ts'
import { toContextId } from '@mnemo/domain/context/types.ts'

import type {
  AcquireClaimResult,
  AcquireClaimWrite,
  AppendResult,
  CreateWorkspaceWrite,
  DeleteWorkspaceResult,
  EntryQuery,
  EntrySlice,
  NewEntry,
  ReleaseClaimResult,
  ReleaseClaimWrite,
  SessionActivity,
  TouchResult,
  WorkspaceListRow,
  WorkspaceRecord,
  WorkspaceStore,
} from '../../../application/ports/WorkspaceStore.ts'
import type { SessionKey } from '../../../application/sessionKey.ts'
import { toUserId, type UserId } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import {
  missions,
  users,
  workspaceClaims,
  workspaceEntries,
  workspaceLinkedContexts,
  workspaceMembers,
  workspaceParticipants,
  workspaces,
} from '../schema.ts'
import { userNameIn } from './userRecords.ts'

type WorkspaceRow = typeof workspaces.$inferSelect
type EntryRow = typeof workspaceEntries.$inferSelect
type ClaimRow = typeof workspaceClaims.$inferSelect
type ParticipantRow = typeof workspaceParticipants.$inferSelect

function parseStrings(json: string): string[] {
  const value: unknown = JSON.parse(json)
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

function toWorkspace(row: WorkspaceRow, linkedContextIds: readonly string[]): Workspace {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    goal: row.goal,
    status: row.status,
    repos: parseStrings(row.repos),
    linkedContextIds: linkedContextIds.map(toContextId),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    lastActivityAt: row.lastActivityAt,
    closedAt: row.closedAt,
  }
}

function sessionRef(
  userId: string,
  userName: string,
  sessionLabel: string,
  repo: string | null,
): SessionRef {
  return { userId, userName, sessionLabel, repo }
}

function toEntry(row: EntryRow, userName: string | null): WorkspaceEntry {
  const author: EntryAuthor =
    row.systemSource !== null
      ? { system: row.systemSource }
      : sessionRef(
          row.authorUserId ?? '',
          userName ?? row.authorUserId ?? '',
          row.authorSessionLabel ?? '',
          row.authorRepo,
        )
  return {
    workspaceId: row.workspaceId,
    seq: row.seq,
    kind: row.kind,
    body: row.body,
    files: parseStrings(row.files),
    author,
    redactions: row.redactions,
    suspicious: row.suspicious,
    replyTo: row.replyTo,
    createdAt: row.createdAt,
  }
}

function toClaim(row: ClaimRow, userName: string): Claim {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    repo: row.repo,
    area: row.area,
    holder: sessionRef(row.holderUserId, userName, row.holderSessionLabel, row.holderRepo),
    acquiredAt: row.acquiredAt,
    expiresAt: row.expiresAt,
  }
}

function toParticipant(row: ParticipantRow, userName: string): Participant {
  return {
    workspaceId: row.workspaceId,
    session: sessionRef(row.userId, userName, row.sessionLabel, row.repo),
    joinedAt: row.joinedAt,
    lastSeenAt: row.lastSeenAt,
    cursor: row.cursor,
  }
}

async function linkedContextIdsIn(db: Db, workspaceId: string): Promise<string[]> {
  const rows = await db
    .select({ contextId: workspaceLinkedContexts.contextId })
    .from(workspaceLinkedContexts)
    .where(eq(workspaceLinkedContexts.workspaceId, workspaceId))
    .orderBy(asc(workspaceLinkedContexts.position))
  return rows.map((row) => row.contextId)
}

function isSessionAuthor(author: NewEntry['author']): author is SessionKey {
  return !('system' in author)
}

/**
 * Verrouille la ligne du workspace jusqu'à la fin de la transaction et renvoie son statut (null s'il
 * n'existe pas). Toujours le premier accès d'une écriture au workspace.
 */
async function lockWorkspace(tx: Db, workspaceId: string): Promise<'open' | 'closed' | null> {
  const [row] = await tx
    .select({ status: workspaces.status })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('update')
  return row?.status ?? null
}

/**
 * Ajoute une entrée DANS la transaction en cours : `seq` = `next_seq`, puis `next_seq + 1`. La
 * lecture de `next_seq` verrouille la ligne du workspace (déjà verrouillée par l'appelant, sauf par
 * la purge globale des claims) : jamais deux fois le même `seq`, jamais de trou.
 */
async function appendIn(
  tx: Db,
  workspaceId: string,
  entry: NewEntry,
  at: Date,
): Promise<WorkspaceEntry> {
  const [workspace] = await tx
    .select({ nextSeq: workspaces.nextSeq })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('update')
  if (!workspace) throw new Error('Workspace inexistant')
  const seq = workspace.nextSeq
  const createdAt = isoDate(at)
  const session = isSessionAuthor(entry.author) ? entry.author : null
  const row = {
    workspaceId,
    seq,
    kind: entry.kind,
    body: entry.body,
    files: JSON.stringify(entry.files),
    authorUserId: session?.userId ?? null,
    authorSessionLabel: session?.sessionLabel ?? null,
    authorRepo: session?.repo ?? null,
    systemSource: 'system' in entry.author ? entry.author.system : null,
    redactions: entry.redactions,
    suspicious: entry.suspicious,
    replyTo: entry.replyTo ?? null,
    createdAt,
  }
  await tx.insert(workspaceEntries).values(row)
  await tx
    .update(workspaces)
    .set({ nextSeq: seq + 1, lastActivityAt: createdAt })
    .where(eq(workspaces.id, workspaceId))
  return toEntry(row, session ? await userNameIn(tx, session.userId) : null)
}

function sessionClaimsCondition(
  workspaceId: string,
  session: Pick<SessionKey, 'userId' | 'sessionLabel'>,
) {
  return and(
    eq(workspaceClaims.workspaceId, workspaceId),
    eq(workspaceClaims.holderUserId, session.userId),
    eq(workspaceClaims.holderSessionLabel, session.sessionLabel),
  )
}

/** Prolonge les claims non expirés de la session (échéance = maintenant + leur TTL). */
async function extendSessionClaimsIn(
  tx: Db,
  workspaceId: string,
  session: SessionKey,
  at: Date,
): Promise<number> {
  const claims = await tx
    .select()
    .from(workspaceClaims)
    .where(
      and(sessionClaimsCondition(workspaceId, session), gt(workspaceClaims.expiresAt, isoDate(at))),
    )
  for (const claim of claims) {
    await tx
      .update(workspaceClaims)
      .set({ expiresAt: leaseUntil(at, claim.ttlMinutes) })
      .where(eq(workspaceClaims.id, claim.id))
  }
  return claims.length
}

/** L'appelant a verrouillé le workspace (`lockWorkspace`). */
async function touchIn(
  tx: Db,
  workspaceId: string,
  session: SessionKey,
  at: Date,
  cursor: number | null,
): Promise<TouchResult> {
  const now = isoDate(at)
  const key = and(
    eq(workspaceParticipants.workspaceId, workspaceId),
    eq(workspaceParticipants.userId, session.userId),
    eq(workspaceParticipants.sessionLabel, session.sessionLabel),
  )
  const [existing] = await tx.select().from(workspaceParticipants).where(key)
  if (existing) {
    await tx
      .update(workspaceParticipants)
      .set({
        lastSeenAt: now,
        repo: session.repo ?? existing.repo,
        // Le curseur n'avance que : une requête en retard ne fait pas relire des entrées déjà vues.
        cursor: cursor === null ? existing.cursor : Math.max(existing.cursor, cursor),
      })
      .where(key)
  } else {
    await tx.insert(workspaceParticipants).values({
      workspaceId,
      userId: session.userId,
      sessionLabel: session.sessionLabel,
      repo: session.repo,
      joinedAt: now,
      lastSeenAt: now,
      cursor: cursor ?? 1,
    })
  }
  const [row] = await tx.select().from(workspaceParticipants).where(key)
  if (!row) throw new Error('Participant introuvable après écriture')
  return {
    participant: toParticipant(row, (await userNameIn(tx, session.userId)) ?? session.userId),
    extendedClaims: await extendSessionClaimsIn(tx, workspaceId, session, at),
  }
}

async function claimsWithNames(db: Db, condition: ReturnType<typeof and>): Promise<Claim[]> {
  const rows = await db
    .select({ claim: workspaceClaims, name: users.name })
    .from(workspaceClaims)
    .innerJoin(users, eq(users.id, workspaceClaims.holderUserId))
    .where(condition)
    .orderBy(asc(workspaceClaims.acquiredAt), asc(workspaceClaims.id))
  return rows.map(({ claim, name }) => toClaim(claim, name))
}

/**
 * Supprime les claims expirés d'un workspace (ou de tous), une entrée système pour chacun. Un claim
 * déjà supprimé par une purge concurrente (le DELETE attend son COMMIT, puis ne trouve plus rien)
 * n'est pas annoncé une seconde fois. Workspaces traités dans l'ordre de leurs identifiants.
 */
async function purgeExpiredIn(
  tx: Db,
  workspaceId: string | null,
  at: Date,
  expired: (claim: Claim) => NewEntry,
): Promise<number> {
  const now = isoDate(at)
  const condition =
    workspaceId === null
      ? lte(workspaceClaims.expiresAt, now)
      : and(eq(workspaceClaims.workspaceId, workspaceId), lte(workspaceClaims.expiresAt, now))
  const claims = (await claimsWithNames(tx, condition)).sort((a, b) =>
    a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0,
  )
  let purged = 0
  for (const claim of claims) {
    const deleted = await tx
      .delete(workspaceClaims)
      .where(eq(workspaceClaims.id, claim.id))
      .returning({ id: workspaceClaims.id })
    if (deleted.length === 0) continue
    await appendIn(tx, claim.workspaceId, expired(claim), at)
    purged += 1
  }
  return purged
}

export class DrizzleWorkspaceStore implements WorkspaceStore {
  private readonly db: Db

  constructor(db: Db) {
    this.db = db
  }

  findBySlug(slug: string): Promise<WorkspaceRecord | null> {
    return this.findWhere(eq(workspaces.slug, slug))
  }

  findById(workspaceId: string): Promise<WorkspaceRecord | null> {
    return this.findWhere(eq(workspaces.id, workspaceId))
  }

  private async findWhere(condition: SQL): Promise<WorkspaceRecord | null> {
    const [row] = await this.db
      .select({ workspace: workspaces, createdByName: users.name })
      .from(workspaces)
      .innerJoin(users, eq(users.id, workspaces.createdBy))
      .where(condition)
    if (!row) return null
    return {
      workspace: toWorkspace(row.workspace, await linkedContextIdsIn(this.db, row.workspace.id)),
      createdByName: row.createdByName,
      closedByName:
        row.workspace.closedBy === null ? null : await userNameIn(this.db, row.workspace.closedBy),
      notifyWebhookConfigured: row.workspace.notifyWebhookEncrypted !== null,
    }
  }

  async notifyWebhookOf(workspaceId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ encrypted: workspaces.notifyWebhookEncrypted })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
    return row?.encrypted ?? null
  }

  async listNotifyWebhooks(): Promise<
    readonly { readonly workspaceId: string; readonly encrypted: string }[]
  > {
    const rows = await this.db
      .select({ workspaceId: workspaces.id, encrypted: workspaces.notifyWebhookEncrypted })
      .from(workspaces)
      .where(isNotNull(workspaces.notifyWebhookEncrypted))
    return rows.flatMap(({ workspaceId, encrypted }) =>
      encrypted === null ? [] : [{ workspaceId, encrypted }],
    )
  }

  async replaceNotifyWebhook(
    workspaceId: string,
    expected: string,
    next: string,
  ): Promise<boolean> {
    const updated = await this.db
      .update(workspaces)
      .set({ notifyWebhookEncrypted: next })
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.notifyWebhookEncrypted, expected)))
      .returning({ id: workspaces.id })
    return updated.length > 0
  }

  setNotifyWebhook(
    workspaceId: string,
    encrypted: string | null,
  ): Promise<'updated' | 'closed' | 'not-found'> {
    return this.db.transaction(async (tx) => {
      const status = await lockWorkspace(tx, workspaceId)
      if (status === null) return 'not-found'
      if (status === 'closed') return 'closed'
      await tx
        .update(workspaces)
        .set({ notifyWebhookEncrypted: encrypted })
        .where(eq(workspaces.id, workspaceId))
      return 'updated'
    })
  }

  async isMember(workspaceId: string, userId: UserId): Promise<boolean> {
    const rows = await this.db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      )
    return rows.length > 0
  }

  async memberIds(workspaceId: string): Promise<readonly UserId[]> {
    const rows = await this.db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId))
    return rows.map((row) => toUserId(row.userId))
  }

  async listMembers(workspaceId: string): Promise<readonly WorkspaceMember[]> {
    const rows = await this.db
      .select({ member: workspaceMembers, name: users.name })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.addedAt), asc(workspaceMembers.userId))
    return rows.map(({ member, name }) => ({
      userId: member.userId,
      name,
      role: member.role,
      addedAt: member.addedAt,
    }))
  }

  async listForMember(userId: UserId, now: Date): Promise<readonly WorkspaceListRow[]> {
    const rows = await this.db
      .select({ workspace: workspaces })
      .from(workspaces)
      .innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(desc(workspaces.lastActivityAt), asc(workspaces.slug))
    const ids = rows.map((row) => row.workspace.id)
    if (ids.length === 0) return []
    const lastSeen = new Map<string, string[]>()
    const participantRows = await this.db
      .select({
        workspaceId: workspaceParticipants.workspaceId,
        lastSeenAt: workspaceParticipants.lastSeenAt,
      })
      .from(workspaceParticipants)
      .where(inArray(workspaceParticipants.workspaceId, ids))
    for (const participant of participantRows) {
      lastSeen.set(participant.workspaceId, [
        ...(lastSeen.get(participant.workspaceId) ?? []),
        participant.lastSeenAt,
      ])
    }
    const claimRows = await this.db
      .select({ workspaceId: workspaceClaims.workspaceId, total: count() })
      .from(workspaceClaims)
      .where(
        and(inArray(workspaceClaims.workspaceId, ids), gt(workspaceClaims.expiresAt, isoDate(now))),
      )
      .groupBy(workspaceClaims.workspaceId)
    const claimCounts = new Map(claimRows.map((row) => [row.workspaceId, row.total]))
    const linked = new Map<string, string[]>()
    const linkRows = await this.db
      .select()
      .from(workspaceLinkedContexts)
      .where(inArray(workspaceLinkedContexts.workspaceId, ids))
      .orderBy(asc(workspaceLinkedContexts.position))
    for (const link of linkRows) {
      linked.set(link.workspaceId, [...(linked.get(link.workspaceId) ?? []), link.contextId])
    }
    return rows.map(({ workspace }) => ({
      workspace: toWorkspace(workspace, linked.get(workspace.id) ?? []),
      participantsLastSeen: lastSeen.get(workspace.id) ?? [],
      activeClaimCount: claimCounts.get(workspace.id) ?? 0,
    }))
  }

  userName(userId: string): Promise<string | null> {
    return userNameIn(this.db, userId)
  }

  create({
    workspace,
    creator,
    entry,
    notifyWebhookEncrypted,
  }: CreateWorkspaceWrite): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // Slug déjà pris, y compris par une création concurrente : pas d'erreur, `false`.
      const inserted = await tx
        .insert(workspaces)
        .values({
          id: workspace.id,
          slug: workspace.slug,
          title: workspace.title,
          goal: workspace.goal,
          status: 'open',
          repos: JSON.stringify(workspace.repos),
          createdBy: workspace.createdBy,
          createdAt: workspace.createdAt,
          lastActivityAt: workspace.lastActivityAt,
          closedAt: null,
          closedBy: null,
          nextSeq: 1,
          notifyWebhookEncrypted,
        })
        .onConflictDoNothing({ target: workspaces.slug })
        .returning({ id: workspaces.id })
      if (inserted.length === 0) return false
      await tx.insert(workspaceMembers).values({
        workspaceId: workspace.id,
        userId: creator,
        role: 'creator',
        addedAt: workspace.createdAt,
      })
      if (workspace.linkedContextIds.length > 0) {
        await tx.insert(workspaceLinkedContexts).values(
          workspace.linkedContextIds.map((contextId, position) => ({
            workspaceId: workspace.id,
            contextId,
            position,
          })),
        )
      }
      await appendIn(tx, workspace.id, entry, new Date(workspace.createdAt))
      return true
    })
  }

  async addMember(workspaceId: string, userId: UserId, at: Date): Promise<void> {
    await this.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role: 'member', addedAt: isoDate(at) })
      .onConflictDoNothing()
  }

  close(
    workspaceId: string,
    by: UserId | null,
    at: Date,
    entry: NewEntry,
  ): Promise<WorkspaceEntry | null> {
    return this.db.transaction(async (tx) => {
      if ((await lockWorkspace(tx, workspaceId)) !== 'open') return null
      const appended = await appendIn(tx, workspaceId, entry, at)
      await tx.delete(workspaceClaims).where(eq(workspaceClaims.workspaceId, workspaceId))
      await tx
        .update(workspaces)
        .set({ status: 'closed', closedAt: isoDate(at), closedBy: by })
        .where(eq(workspaces.id, workspaceId))
      return appended
    })
  }

  delete(workspaceId: string): Promise<DeleteWorkspaceResult> {
    return this.db.transaction(async (tx): Promise<DeleteWorkspaceResult> => {
      const status = await lockWorkspace(tx, workspaceId)
      if (status === null) return { kind: 'not-found' }
      // Les missions rattachées sont verrouillées AVANT le décompte : une mission créée en parallèle
      // attend le verrou de la ligne du workspace (clé étrangère) puis échoue, mais un `reopen`
      // (simple UPDATE du statut) ne touche pas à `workspace_id` et ne prend aucun verrou sur cette
      // ligne. Verrouillée ici, la mission attend ce `reopen` et son statut est relu à jour
      // (READ COMMITTED) ; un `reopen` qui arrive après trouve la mission détachée, et son
      // écriture au journal du workspace supprimé est absorbée par le journal (journalisée en erreur).
      const attached = await tx
        .select({ id: missions.id, status: missions.status })
        .from(missions)
        .where(eq(missions.workspaceId, workspaceId))
        .for('update')
      const live = attached.filter((mission) =>
        LIVING_STATUSES.some((status) => status === mission.status),
      ).length
      const verdict = canDeleteWorkspace({ status }, live)
      if (!verdict.ok) return { kind: 'refused', verdict }
      // Clés étrangères sans cascade : tout ce qui référence la ligne part d'abord ; les missions
      // closes (verrouillées, donc inchangées depuis le décompte) survivent, détachées.
      const detached = await tx
        .update(missions)
        .set({ workspaceId: null })
        .where(
          and(eq(missions.workspaceId, workspaceId), inArray(missions.status, PURGEABLE_STATUSES)),
        )
        .returning({ id: missions.id })
      if (detached.length !== attached.length) {
        throw new Error(`suppression du workspace ${workspaceId} : missions rattachées modifiées`)
      }
      await tx.delete(workspaceEntries).where(eq(workspaceEntries.workspaceId, workspaceId))
      await tx.delete(workspaceClaims).where(eq(workspaceClaims.workspaceId, workspaceId))
      await tx
        .delete(workspaceParticipants)
        .where(eq(workspaceParticipants.workspaceId, workspaceId))
      await tx.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId))
      await tx
        .delete(workspaceLinkedContexts)
        .where(eq(workspaceLinkedContexts.workspaceId, workspaceId))
      await tx.delete(workspaces).where(eq(workspaces.id, workspaceId))
      return { kind: 'deleted' }
    })
  }

  async listIdleOpen(before: Date): Promise<readonly Workspace[]> {
    const rows = await this.db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.status, 'open'), lte(workspaces.lastActivityAt, isoDate(before))))
    return rows.map((row) => toWorkspace(row, []))
  }

  appendEntry(
    workspaceId: string,
    entry: NewEntry,
    at: Date,
    activity: SessionActivity | null,
  ): Promise<AppendResult> {
    return this.db.transaction(async (tx): Promise<AppendResult> => {
      if ((await lockWorkspace(tx, workspaceId)) !== 'open') return { kind: 'closed' }
      const appended = await appendIn(tx, workspaceId, entry, at)
      if (activity) await touchIn(tx, workspaceId, activity.session, activity.at, null)
      return { kind: 'appended', entry: appended }
    })
  }

  async readEntries(
    workspaceId: string,
    { since, before, limit }: EntryQuery,
  ): Promise<EntrySlice> {
    const base = this.db
      .select({ entry: workspaceEntries, name: users.name })
      .from(workspaceEntries)
      .leftJoin(users, eq(users.id, workspaceEntries.authorUserId))
    const rows =
      before === undefined
        ? await base
            .where(
              and(
                eq(workspaceEntries.workspaceId, workspaceId),
                gte(workspaceEntries.seq, since ?? 1),
              ),
            )
            .orderBy(asc(workspaceEntries.seq))
            .limit(limit + 1)
        : (
            await base
              .where(
                and(
                  eq(workspaceEntries.workspaceId, workspaceId),
                  lt(workspaceEntries.seq, before),
                ),
              )
              .orderBy(desc(workspaceEntries.seq))
              .limit(limit + 1)
          ).reverse()
    const hasMore = rows.length > limit
    const kept =
      before === undefined ? rows.slice(0, limit) : rows.slice(Math.max(0, rows.length - limit))
    return { entries: kept.map(({ entry, name }) => toEntry(entry, name)), hasMore }
  }

  async latestEntries(
    workspaceId: string,
    kind: EntryKind | null,
    limit: number,
  ): Promise<readonly WorkspaceEntry[]> {
    const rows = await this.db
      .select({ entry: workspaceEntries, name: users.name })
      .from(workspaceEntries)
      .leftJoin(users, eq(users.id, workspaceEntries.authorUserId))
      .where(
        kind === null
          ? eq(workspaceEntries.workspaceId, workspaceId)
          : and(eq(workspaceEntries.workspaceId, workspaceId), eq(workspaceEntries.kind, kind)),
      )
      .orderBy(desc(workspaceEntries.seq))
      .limit(limit)
    return rows.reverse().map(({ entry, name }) => toEntry(entry, name))
  }

  async entryCounts(workspaceId: string): Promise<EntryCounts> {
    const rows = await this.db
      .select({ kind: workspaceEntries.kind, total: count() })
      .from(workspaceEntries)
      .where(eq(workspaceEntries.workspaceId, workspaceId))
      .groupBy(workspaceEntries.kind)
    const totals = new Map(rows.map((row) => [row.kind, row.total]))
    const counts: Record<EntryKind, number> = {
      note: 0,
      decision: 0,
      question: 0,
      handoff: 0,
      status: 0,
      system: 0,
    }
    for (const kind of ENTRY_KINDS) counts[kind] = totals.get(kind) ?? 0
    return counts
  }

  async entryKind(workspaceId: string, seq: number): Promise<EntryKind | null> {
    const [row] = await this.db
      .select({ kind: workspaceEntries.kind })
      .from(workspaceEntries)
      .where(and(eq(workspaceEntries.workspaceId, workspaceId), eq(workspaceEntries.seq, seq)))
    return row?.kind ?? null
  }

  async openQuestionsIn(workspaceIds: readonly string[]): Promise<readonly WorkspaceEntry[]> {
    if (workspaceIds.length === 0) return []
    const rows = await this.db
      .select({ entry: workspaceEntries, name: users.name })
      .from(workspaceEntries)
      .leftJoin(users, eq(users.id, workspaceEntries.authorUserId))
      .where(this.openQuestionFilter(workspaceIds))
      .orderBy(asc(workspaceEntries.workspaceId), asc(workspaceEntries.seq))
    return rows.map(({ entry, name }) => toEntry(entry, name))
  }

  async countOpenQuestions(workspaceIds: readonly string[]): Promise<number> {
    if (workspaceIds.length === 0) return 0
    const [row] = await this.db
      .select({ total: count() })
      .from(workspaceEntries)
      .where(this.openQuestionFilter(workspaceIds))
    return row?.total ?? 0
  }

  /** Question sans réponse : aucune entrée du même workspace dont `reply_to` vise son `seq` (index). */
  private openQuestionFilter(workspaceIds: readonly string[]): SQL | undefined {
    const reply = alias(workspaceEntries, 'reply')
    return and(
      inArray(workspaceEntries.workspaceId, [...workspaceIds]),
      eq(workspaceEntries.kind, 'question'),
      notExists(
        this.db
          .select({ seq: reply.seq })
          .from(reply)
          .where(
            and(
              eq(reply.workspaceId, workspaceEntries.workspaceId),
              eq(reply.replyTo, workspaceEntries.seq),
            ),
          ),
      ),
    )
  }

  acquireClaim(write: AcquireClaimWrite): Promise<AcquireClaimResult> {
    const { workspaceId, session, repo, area, ttlMinutes, at } = write
    return this.db.transaction(async (tx): Promise<AcquireClaimResult> => {
      if ((await lockWorkspace(tx, workspaceId)) !== 'open') return { kind: 'closed' }
      await purgeExpiredIn(tx, workspaceId, at, write.expired)
      const active = await claimsWithNames(
        tx,
        and(eq(workspaceClaims.workspaceId, workspaceId), eq(workspaceClaims.repo, repo)),
      )
      const own = active.find(
        (claim) => isSameSession(claim.holder, session) && claim.area === area,
      )
      if (own) {
        const expiresAt = leaseUntil(at, ttlMinutes)
        await tx
          .update(workspaceClaims)
          .set({ expiresAt, ttlMinutes })
          .where(eq(workspaceClaims.id, own.id))
        return { kind: 'renewed', claim: { ...own, expiresAt } }
      }
      const conflict = active.find(
        (claim) => !isSameSession(claim.holder, session) && claimsOverlap(claim, { repo, area }),
      )
      if (conflict) return { kind: 'conflict', claim: conflict }
      const row = {
        id: write.id,
        workspaceId,
        repo,
        area,
        holderUserId: session.userId,
        holderSessionLabel: session.sessionLabel,
        holderRepo: session.repo,
        acquiredAt: isoDate(at),
        expiresAt: leaseUntil(at, ttlMinutes),
        ttlMinutes,
      }
      await tx.insert(workspaceClaims).values(row)
      const claim = toClaim(row, (await userNameIn(tx, session.userId)) ?? session.userId)
      await appendIn(tx, workspaceId, write.announce(claim), at)
      return { kind: 'acquired', claim }
    })
  }

  releaseClaim({
    workspaceId,
    claimId,
    holder,
    at,
    announce,
  }: ReleaseClaimWrite): Promise<ReleaseClaimResult> {
    return this.db.transaction(async (tx): Promise<ReleaseClaimResult> => {
      if ((await lockWorkspace(tx, workspaceId)) !== 'open') return { kind: 'closed' }
      const [claim] = await claimsWithNames(
        tx,
        and(eq(workspaceClaims.workspaceId, workspaceId), eq(workspaceClaims.id, claimId)),
      )
      if (!claim) return { kind: 'not-found' }
      if (holder !== null && !isSameSession(claim.holder, holder)) return { kind: 'not-holder' }
      await tx.delete(workspaceClaims).where(eq(workspaceClaims.id, claimId))
      return {
        kind: 'released',
        claim,
        entry: await appendIn(tx, workspaceId, announce(claim), at),
      }
    })
  }

  activeClaims(workspaceId: string, now: Date): Promise<readonly Claim[]> {
    return claimsWithNames(
      this.db,
      and(
        eq(workspaceClaims.workspaceId, workspaceId),
        gt(workspaceClaims.expiresAt, isoDate(now)),
      ),
    )
  }

  opposableClaims(
    workspaceId: string,
    repo: string,
    except: Pick<SessionKey, 'userId' | 'sessionLabel'>,
    now: Date,
  ): Promise<readonly Claim[]> {
    return claimsWithNames(
      this.db,
      and(
        eq(workspaceClaims.workspaceId, workspaceId),
        eq(workspaceClaims.repo, repo),
        gt(workspaceClaims.expiresAt, isoDate(now)),
        or(
          ne(workspaceClaims.holderUserId, except.userId),
          ne(workspaceClaims.holderSessionLabel, except.sessionLabel),
        ),
      ),
    )
  }

  purgeExpiredClaims(now: Date, expired: (claim: Claim) => NewEntry): Promise<number> {
    return this.db.transaction((tx) => purgeExpiredIn(tx, null, now, expired))
  }

  touchParticipant(
    workspaceId: string,
    session: SessionKey,
    at: Date,
    cursor: number | null,
  ): Promise<TouchResult> {
    return this.db.transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId)
      return touchIn(tx, workspaceId, session, at, cursor)
    })
  }

  async participants(workspaceId: string): Promise<readonly Participant[]> {
    const rows = await this.db
      .select({ participant: workspaceParticipants, name: users.name })
      .from(workspaceParticipants)
      .innerJoin(users, eq(users.id, workspaceParticipants.userId))
      .where(eq(workspaceParticipants.workspaceId, workspaceId))
      .orderBy(desc(workspaceParticipants.lastSeenAt), asc(workspaceParticipants.sessionLabel))
    return rows.map(({ participant, name }) => toParticipant(participant, name))
  }
}
