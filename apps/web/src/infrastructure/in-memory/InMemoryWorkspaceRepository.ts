import type { Clock } from '../../application/ports/Clock.ts'
import type {
  CreateWorkspaceCommand,
  EntryQuery,
  UpdateWorkspaceCommand,
  NewEntryCommand,
  WorkspaceListFilter,
  WorkspaceRepository,
} from '../../application/ports/WorkspaceRepository.ts'
import {
  WorkspaceClosedError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
  WorkspaceRuleError,
} from '@mnemo/domain/shared/errors.ts'
import { containsSecret } from '@mnemo/domain/context/scan.ts'
import {
  isSessionActive,
  UI_SESSION_LABEL,
  type SessionRef,
} from '@mnemo/domain/sessions/session.ts'
import { LIVING_STATUSES } from '@mnemo/domain/missions/purge.ts'
import { canDeleteWorkspace } from '@mnemo/domain/workspaces/delete.ts'
import { deriveWorkspaceStatus } from '@mnemo/domain/workspaces/activity.ts'
import { isClaimExpired } from '@mnemo/domain/workspaces/claims.ts'
import { answeredSeqs, openQuestions, reviewReply } from '@mnemo/domain/workspaces/questions.ts'
import { redactEntry } from '@mnemo/domain/workspaces/redaction.ts'
import { reviewNotifyWebhook } from '@mnemo/domain/workspaces/teamsNotification.ts'
import {
  ENTRY_KINDS,
  ENTRY_MAX_LENGTH,
  WORKSPACE_SLUG_PATTERN,
  type EntryCounts,
  type EntryKind,
  type EntryPage,
  type LinkedContext,
  type OpenQuestionList,
  type SystemSource,
  type WorkspaceDetail,
  type WorkspaceEntry,
  type WorkspaceList,
} from '@mnemo/domain/workspaces/types.ts'
import { DEMO_USERS } from '@mnemo/domain/fixtures/workspaces.ts'
import {
  appendEntry,
  isReaderMember,
  visibleState,
  type InMemoryState,
  type NewInMemoryEntry,
  type WorkspaceRecord,
} from './InMemoryStore.ts'
import { openQuestionsOf } from './inbox.ts'
import type { MockMode } from './mockMode.ts'
import {
  simulateMutation,
  simulatePrimary,
  simulateSecondary,
  storageBusyError,
  type SimulationOptions,
} from './simulation.ts'

/** Utilisateur de la démo (celui du jeton de dev côté serveur). */
const CURRENT_USER = DEMO_USERS.brice

function nameOf(userId: string): string {
  return Object.values(DEMO_USERS).find((user) => user.id === userId)?.name ?? userId
}

/**
 * Comme le serveur : URL revue par le domaine, jamais conservée. Vide ou null : aucun webhook.
 * @throws WorkspaceRuleError `notify-webhook-invalid`
 */
function reviewedWebhook(raw: string | null): boolean {
  if (raw === null || raw.trim() === '') return false
  if (!reviewNotifyWebhook(raw).ok) throw new WorkspaceRuleError('notify-webhook-invalid')
  return true
}

function emptyCounts(): Record<EntryKind, number> {
  return { note: 0, decision: 0, question: 0, handoff: 0, status: 0, system: 0 }
}

/**
 * Workspaces en mémoire : joue le rôle du serveur (appartenance, fermeture, scan des entrées,
 * numérotation sans trou). Modes : `ws-empty` (aucun workspace), `ws-closed` (tout workspace est
 * présenté fermé), `ws-forbidden` (accès refusé au détail).
 */
export class InMemoryWorkspaceRepository implements WorkspaceRepository {
  constructor(
    private readonly state: InMemoryState,
    private readonly simulation: SimulationOptions,
    private readonly clock: Clock,
  ) {}

  list(filter: WorkspaceListFilter): Promise<WorkspaceList> {
    return simulatePrimary(this.simulation, () => {
      const now = this.clock.now()
      // Comme le serveur (`listForMember`) : seulement les workspaces dont le lecteur est membre.
      const items = this.records()
        .filter((record) => isReaderMember(record))
        .map((record) => this.view(record))
        .sort((a, b) => b.workspace.lastActivityAt.localeCompare(a.workspace.lastActivityAt))
        .map((record) => ({
          workspace: record.workspace,
          displayStatus: deriveWorkspaceStatus(record.workspace, now),
          activeSessions: record.participants.filter((p) => isSessionActive(p.lastSeenAt, now))
            .length,
          sessionCount: record.participants.length,
          claimCount: this.activeClaims(record).length,
        }))
      const open = items.filter((item) => item.workspace.status === 'open').length
      return {
        items: filter === 'all' ? items : items.filter((item) => item.workspace.status === filter),
        counts: { open, closed: items.length - open, all: items.length },
      }
    })
  }

  get(slug: string): Promise<WorkspaceDetail> {
    return simulatePrimary(this.simulation, () => this.detail(this.access(slug)))
  }

  create(command: CreateWorkspaceCommand): Promise<WorkspaceDetail> {
    return simulateMutation(this.simulation, () => {
      const title = command.title.trim()
      if (title === '') throw new WorkspaceRuleError('title-empty')
      if (!WORKSPACE_SLUG_PATTERN.test(command.slug)) throw new WorkspaceRuleError('slug-invalid')
      if (containsSecret(title) || containsSecret(command.goal)) {
        throw new WorkspaceRuleError('secret-in-metadata')
      }
      if (this.state.workspaces.some((record) => record.workspace.slug === command.slug)) {
        throw new WorkspaceRuleError('slug-taken')
      }
      const notifyWebhookConfigured = reviewedWebhook(command.notifyWebhook ?? null)
      const linkedContextIds = command.linkedContextIds.map((id) => {
        const context = this.state.contexts.find((record) => record.context.id === id)?.context
        if (context?.status !== 'published') throw new WorkspaceRuleError('unknown-context')
        return context.id
      })
      const at = this.clock.now().toISOString()
      const record: WorkspaceRecord = {
        workspace: {
          id: `ws-${command.slug}`,
          slug: command.slug,
          title,
          goal: command.goal.trim(),
          status: 'open',
          repos: [...new Set(command.repos)],
          linkedContextIds,
          createdBy: CURRENT_USER.id,
          createdAt: at,
          lastActivityAt: at,
          closedAt: null,
        },
        closedBy: null,
        members: [{ userId: CURRENT_USER.id, role: 'creator', addedAt: at }],
        participants: [],
        claims: [],
        entries: [],
        notifyWebhookConfigured,
      }
      this.state.workspaces.push(record)
      this.appendSystem(record, 'lifecycle', `Workspace créé par ${CURRENT_USER.name}.`)
      return this.detail(record)
    })
  }

  updateSettings(slug: string, command: UpdateWorkspaceCommand): Promise<WorkspaceDetail> {
    return simulateMutation(this.simulation, () => {
      const record = this.writable(slug)
      const configured = reviewedWebhook(command.notifyWebhook)
      record.notifyWebhookConfigured = configured
      this.appendSystem(
        record,
        'lifecycle',
        configured
          ? `${CURRENT_USER.name} a configuré la notification Teams des questions.`
          : `${CURRENT_USER.name} a retiré la notification Teams des questions.`,
      )
      return this.detail(record)
    })
  }

  sendTestNotification(slug: string): Promise<{ readonly delivered: boolean }> {
    return simulateMutation(this.simulation, () => {
      const record = this.access(slug)
      if (record.notifyWebhookConfigured !== true) {
        throw new WorkspaceRuleError('notify-webhook-missing')
      }
      // Rien ne part sur le réseau en mode démo : l'envoi est réputé accepté.
      return { delivered: true }
    })
  }

  close(slug: string): Promise<WorkspaceDetail> {
    return simulateMutation(this.simulation, () => {
      const record = this.writable(slug)
      this.appendSystem(
        record,
        'lifecycle',
        `Workspace fermé par ${CURRENT_USER.name} : lecture seule, claims libérés.`,
      )
      record.workspace = {
        ...record.workspace,
        status: 'closed',
        closedAt: this.clock.now().toISOString(),
      }
      record.closedBy = CURRENT_USER.id
      record.claims = []
      return this.detail(record)
    })
  }

  delete(slug: string): Promise<void> {
    return simulateMutation(this.simulation, () => {
      const record = this.access(slug)
      const live = this.state.missions.filter(
        ({ mission }) =>
          mission.workspaceId === record.workspace.id &&
          LIVING_STATUSES.some((status) => status === mission.status),
      ).length
      const verdict = canDeleteWorkspace(record.workspace, live)
      if (!verdict.ok) throw new WorkspaceRuleError(verdict.reason)
      // Comme le serveur : les missions closes survivent, détachées.
      for (const missionRecord of this.state.missions) {
        if (missionRecord.mission.workspaceId === record.workspace.id) {
          missionRecord.mission = { ...missionRecord.mission, workspaceId: null }
        }
      }
      this.state.workspaces = this.state.workspaces.filter(
        (candidate) => candidate.workspace.id !== record.workspace.id,
      )
    })
  }

  readEntries(slug: string, query: EntryQuery): Promise<EntryPage> {
    return simulateSecondary(this.simulation, () => {
      const { entries } = this.access(slug)
      const limit = Math.min(Math.max(1, query.limit), 100)
      if ('before' in query) {
        const older = entries.filter((entry) => entry.seq < query.before)
        const page = older.slice(-limit)
        const last = page.at(-1)
        return {
          entries: page,
          nextSeq: last === undefined ? query.before : last.seq + 1,
          hasMore: older.length > page.length,
        }
      }
      const newer = entries.filter((entry) => entry.seq >= query.since)
      const page = newer.slice(0, limit)
      const last = page.at(-1)
      return {
        entries: page,
        nextSeq: last === undefined ? query.since : last.seq + 1,
        hasMore: newer.length > page.length,
      }
    })
  }

  postEntry(
    slug: string,
    { kind, body, replyTo = null }: NewEntryCommand,
  ): Promise<WorkspaceEntry> {
    return simulateMutation(this.simulation, () => {
      const record = this.writable(slug)
      if (body.trim() === '') throw new WorkspaceRuleError('entry-empty')
      if (body.length > ENTRY_MAX_LENGTH) throw new WorkspaceRuleError('entry-too-long')
      // Comme le serveur : une question du MÊME workspace, pour une note ou une décision.
      const target = record.entries.find((entry) => entry.seq === replyTo) ?? null
      const violation = reviewReply(kind, replyTo, target)
      if (violation !== null) throw new WorkspaceRuleError(violation)
      const scanned = redactEntry(body)
      const author: SessionRef = {
        userId: CURRENT_USER.id,
        userName: CURRENT_USER.name,
        sessionLabel: UI_SESSION_LABEL,
        repo: null,
      }
      return this.append(record, {
        kind,
        body: scanned.body,
        files: [],
        author,
        redactions: scanned.redactions,
        suspicious: scanned.suspicious,
        replyTo,
      })
    })
  }

  openQuestions(): Promise<OpenQuestionList> {
    return simulatePrimary(this.simulation, () => {
      // Accueil : la section Questions échoue seule, les autres restent utilisables.
      if (this.mode() === 'inbox-error-questions') throw storageBusyError()
      return openQuestionsOf(this.records().map((record) => this.view(record)))
    })
  }

  forceReleaseClaim(slug: string, claimId: string): Promise<void> {
    return simulateMutation(this.simulation, () => {
      const record = this.writable(slug)
      const claim = record.claims.find((candidate) => candidate.id === claimId)
      if (!claim) throw new WorkspaceRuleError('unknown-claim')
      record.claims = record.claims.filter((candidate) => candidate.id !== claimId)
      const holder = claim.holder.sessionLabel
      this.appendSystem(
        record,
        'claim',
        `${CURRENT_USER.name} a libéré de force ${claim.area} (${claim.repo}), réservé par ${holder}. ` +
          `${holder} : vérifier l’état de la zone avant d’y écrire à nouveau.`,
      )
    })
  }

  // ── Interne ────────────────────────────────────────────────────────────────

  private mode(): MockMode {
    return this.simulation.mode()
  }

  private records(): WorkspaceRecord[] {
    return this.mode() === 'ws-empty' ? [] : visibleState(this.state, this.mode()).workspaces
  }

  /** `ws-closed` : tout workspace est présenté fermé (maquette 28), sans toucher à l'état. */
  private view(record: WorkspaceRecord): WorkspaceRecord {
    if (this.mode() !== 'ws-closed' || record.workspace.status === 'closed') return record
    return {
      ...record,
      workspace: {
        ...record.workspace,
        status: 'closed',
        closedAt: this.clock.now().toISOString(),
      },
      closedBy: CURRENT_USER.id,
      claims: [],
    }
  }

  /** @throws WorkspaceNotFoundError, WorkspaceForbiddenError */
  private access(slug: string): WorkspaceRecord {
    const record = this.records().find((candidate) => candidate.workspace.slug === slug)
    if (!record) throw new WorkspaceNotFoundError(slug)
    if (this.mode() === 'ws-forbidden' || !isReaderMember(record)) {
      throw new WorkspaceForbiddenError(slug)
    }
    return this.view(record)
  }

  private writable(slug: string): WorkspaceRecord {
    const record = this.access(slug)
    if (record.workspace.status === 'closed') throw new WorkspaceClosedError(slug)
    return record
  }

  private activeClaims(record: WorkspaceRecord) {
    const now = this.clock.now()
    return record.workspace.status === 'closed'
      ? []
      : record.claims.filter((claim) => !isClaimExpired(claim, now))
  }

  private append(record: WorkspaceRecord, entry: NewInMemoryEntry): WorkspaceEntry {
    return appendEntry(record, entry, this.clock.now())
  }

  private appendSystem(record: WorkspaceRecord, system: SystemSource, body: string): void {
    this.append(record, {
      kind: 'system',
      body,
      files: [],
      author: { system },
      redactions: 0,
      suspicious: false,
    })
  }

  private linkedContexts(record: WorkspaceRecord): LinkedContext[] {
    return record.workspace.linkedContextIds.flatMap((id) => {
      const context = this.state.contexts.find((candidate) => candidate.context.id === id)?.context
      const version = context?.publishedVersion?.number
      return context && version !== undefined && context.status === 'published'
        ? [{ id: context.id, slug: context.slug, title: context.title, version }]
        : []
    })
  }

  private detail(record: WorkspaceRecord): WorkspaceDetail {
    const now = this.clock.now()
    const counts = emptyCounts()
    for (const entry of record.entries) counts[entry.kind] += 1
    const entryCounts: EntryCounts = counts
    const open = openQuestions(record.entries, answeredSeqs(record.entries))
    return {
      workspace: record.workspace,
      displayStatus: deriveWorkspaceStatus(record.workspace, now),
      createdByName: nameOf(record.workspace.createdBy),
      closedByName: record.closedBy === null ? null : nameOf(record.closedBy),
      members: record.members.map((member) => ({ ...member, name: nameOf(member.userId) })),
      participants: [...record.participants]
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
        .map((participant) => ({
          ...participant,
          active: isSessionActive(participant.lastSeenAt, now),
        })),
      claims: this.activeClaims(record),
      linkedContexts: this.linkedContexts(record),
      entryCount: ENTRY_KINDS.reduce((sum, kind) => sum + entryCounts[kind], 0),
      entryCounts,
      openQuestions: open,
      resolvedQuestionCount: counts.question - open.length,
      notifyWebhookConfigured: record.notifyWebhookConfigured === true,
    }
  }
}
