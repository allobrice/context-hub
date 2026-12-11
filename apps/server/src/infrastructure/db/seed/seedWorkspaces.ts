/**
 * Workspaces de démo (maquettes 23 à 30). Les dates des fixtures sont relatives à `DEMO_NOW` : elles
 * sont décalées sur le « maintenant » du seed, pour que les claims, l'activité des sessions et le
 * statut « Inactif » gardent le sens des maquettes quel que soit le jour où l'on seede.
 */
import { DEMO_NOW } from '@mnemo/domain/fixtures/now.ts'
import { WORKSPACE_FIXTURES, type WorkspaceFixture } from '@mnemo/domain/fixtures/workspaces.ts'
import { isSystemAuthor, type WorkspaceEntry } from '@mnemo/domain/workspaces/types.ts'

import type { Db } from '../connection.ts'
import {
  workspaceClaims,
  workspaceEntries,
  workspaceLinkedContexts,
  workspaceMembers,
  workspaceParticipants,
  workspaces,
} from '../schema.ts'

const CLAIM_TTL_MINUTES = 30

function shifter(now: Date): (iso: string) => string {
  const offset = now.getTime() - Date.parse(DEMO_NOW)
  return (iso) => new Date(Date.parse(iso) + offset).toISOString()
}

function entryRow(entry: WorkspaceEntry, shift: (iso: string) => string) {
  const session = isSystemAuthor(entry.author) ? null : entry.author
  return {
    workspaceId: entry.workspaceId,
    seq: entry.seq,
    kind: entry.kind,
    body: entry.body,
    files: JSON.stringify(entry.files),
    authorUserId: session?.userId ?? null,
    authorSessionLabel: session?.sessionLabel ?? null,
    authorRepo: session?.repo ?? null,
    systemSource: isSystemAuthor(entry.author) ? entry.author.system : null,
    redactions: entry.redactions,
    suspicious: entry.suspicious,
    replyTo: entry.replyTo,
    createdAt: shift(entry.createdAt),
  }
}

async function seedWorkspace(
  db: Db,
  fixture: WorkspaceFixture,
  shift: (iso: string) => string,
): Promise<void> {
  const { workspace } = fixture
  await db.insert(workspaces).values({
    id: workspace.id,
    slug: workspace.slug,
    title: workspace.title,
    goal: workspace.goal,
    status: workspace.status,
    repos: JSON.stringify(workspace.repos),
    createdBy: workspace.createdBy,
    createdAt: shift(workspace.createdAt),
    lastActivityAt: shift(workspace.lastActivityAt),
    closedAt: workspace.closedAt === null ? null : shift(workspace.closedAt),
    closedBy: workspace.closedAt === null ? null : workspace.createdBy,
    nextSeq: fixture.entries.length + 1,
  })
  for (const member of fixture.members) {
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: workspace.id, ...member, addedAt: shift(member.addedAt) })
  }
  for (const [position, contextId] of workspace.linkedContextIds.entries()) {
    await db
      .insert(workspaceLinkedContexts)
      .values({ workspaceId: workspace.id, contextId, position })
  }
  for (const entry of fixture.entries)
    await db.insert(workspaceEntries).values(entryRow(entry, shift))
  for (const claim of fixture.claims) {
    await db.insert(workspaceClaims).values({
      id: claim.id,
      workspaceId: claim.workspaceId,
      repo: claim.repo,
      area: claim.area,
      holderUserId: claim.holder.userId,
      holderSessionLabel: claim.holder.sessionLabel,
      holderRepo: claim.holder.repo,
      acquiredAt: shift(claim.acquiredAt),
      expiresAt: shift(claim.expiresAt),
      ttlMinutes: CLAIM_TTL_MINUTES,
    })
  }
  for (const participant of fixture.participants) {
    await db.insert(workspaceParticipants).values({
      workspaceId: participant.workspaceId,
      userId: participant.session.userId,
      sessionLabel: participant.session.sessionLabel,
      repo: participant.session.repo,
      joinedAt: shift(participant.joinedAt),
      lastSeenAt: shift(participant.lastSeenAt),
      cursor: participant.cursor,
    })
  }
}

/** À appeler dans la transaction du seed de démo, après les utilisateurs et les contextes. */
export async function seedWorkspaces(db: Db, now: Date): Promise<void> {
  const shift = shifter(now)
  for (const fixture of WORKSPACE_FIXTURES) await seedWorkspace(db, fixture, shift)
}
