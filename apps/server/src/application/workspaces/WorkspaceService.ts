/**
 * Cas d'usage des Workspaces (SPEC §7), partagés par REST et MCP.
 *
 * - Accès : seuls les membres (créateur, invités) ; un non-membre reçoit WorkspaceForbiddenError.
 * - Fermé : lecture seule (WorkspaceClosedError sur toute écriture).
 * - Toute écriture passe par le scan : secrets REMPLACÉS, injection suspecte signalée.
 * - Les invariants de concurrence (seq, claims) sont tenus par le store, dans une transaction.
 */
import { containsSecret } from '@mnemo/domain/context/scan.ts'
import { slugify } from '@mnemo/domain/context/slug.ts'
import type { ContextId } from '@mnemo/domain/context/types.ts'
import { resourceUri } from '@mnemo/domain/context/uri.ts'
import {
  ClaimConflictError,
  DraftRejectedError,
  WorkspaceClosedError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
  WorkspaceRuleError,
} from '@mnemo/domain/shared/errors.ts'
import { isSameSession, isSessionActive, UI_SESSION_LABEL } from '@mnemo/domain/sessions/session.ts'
import { normalizeRepoPath } from '@mnemo/domain/shared/repo.ts'
import { deriveWorkspaceStatus } from '@mnemo/domain/workspaces/activity.ts'
import { claimCovers, normalizeArea } from '@mnemo/domain/workspaces/claims.ts'
import { buildDelta, buildDigest, type Delta } from '@mnemo/domain/workspaces/digest.ts'
import { compareOpenQuestions, reviewReply } from '@mnemo/domain/workspaces/questions.ts'
import { redactEntry } from '@mnemo/domain/workspaces/redaction.ts'
import {
  adaptiveCardMessage,
  questionNotification,
  reviewNotifyWebhook,
  testNotification,
  type NotificationMessage,
} from '@mnemo/domain/workspaces/teamsNotification.ts'
import {
  CLAIM_TTL_DEFAULT_MINUTES,
  DELTA_BUDGET_TOKENS,
  DIGEST_BUDGET_TOKENS,
  ENTRY_MAX_LENGTH,
  WORKSPACE_AUTO_CLOSE_MS,
  type AuthoredEntryKind,
  type CheckWriteResult,
  type Claim,
  type EntryPage,
  type HeartbeatResult,
  type JoinResult,
  type LinkedContext,
  OPEN_QUESTION_LIMIT,
  type OpenQuestion,
  type OpenQuestionList,
  type Participant,
  type ParticipantView,
  type SyncResult,
  type SystemSource,
  type Workspace,
  type WorkspaceDetail,
  type WorkspaceEntry,
  type WorkspaceList,
  type WorkspaceStatus,
} from '@mnemo/domain/workspaces/types.ts'

import type { ContextService } from '../contexts/ContextService.ts'
import { checkLinkedContexts, resolveLinkedContexts } from '../contexts/linkedContexts.ts'
import type { Cipher } from '../ports/Cipher.ts'
import type { Clock } from '../ports/Clock.ts'
import type { Logger } from '../ports/Logger.ts'
import { NotificationDeliveryError, type QuestionNotifier } from '../ports/QuestionNotifier.ts'
import type { ContextDetail, ContextStore } from '../ports/ContextStore.ts'
import type { WorkspaceEvents } from '../ports/WorkspaceEvents.ts'
import type {
  NewEntry,
  ReleaseClaimResult,
  WorkspaceRecord,
  WorkspaceStore,
} from '../ports/WorkspaceStore.ts'
import { sessionKey, type SessionInput, type SessionKey } from '../sessionKey.ts'
import { toUserId, type Viewer } from '../viewer.ts'

/** Un blocage par hook n'est journalisé qu'une fois par (claim, session) sur cette fenêtre. */
export const BLOCKED_WRITE_DEDUP_MS = 5 * 60 * 1000
/** Entrées récentes lues pour construire le résumé. */
const DIGEST_RECENT_ENTRIES = 30
const DIGEST_DECISIONS = 5
const ENTRY_PAGE_MAX = 100

export type WorkspaceListFilter = WorkspaceStatus | 'all'

export interface CreateWorkspaceInput {
  readonly title: string
  readonly slug: string
  readonly goal: string
  readonly repos: readonly string[]
  readonly linkedContextIds: readonly string[]
  /** URL du webhook Workflows Teams (un secret) ; null ou absente : aucune notification. */
  readonly notifyWebhook?: string | null | undefined
}

export interface UpdateWorkspaceInput {
  /** null : retire le webhook. */
  readonly notifyWebhook: string | null
}

export interface PostEntryInput extends SessionInput {
  readonly kind: AuthoredEntryKind
  readonly body: string
  readonly files: readonly string[]
  /** `seq` d'une question du même workspace (note ou décision seulement). */
  readonly replyTo?: number | null | undefined
}

export interface ClaimInput {
  readonly session: string
  /** Absent : le repo déclaré par la session à son join (pas de saisie par le modèle). */
  readonly repo?: string | undefined
  readonly area: string
  readonly ttlMinutes?: number | undefined
}

export interface ReleaseInput {
  readonly session: string
  /** Repo des zones à libérer ; null : tous les repos (`/mnemo:leave`). */
  readonly repo: string | null
  /** Zone à libérer ; absente : tous les claims de la session dans ce(s) repo(s). */
  readonly area?: string | undefined
}

export interface EntriesInput {
  readonly since?: number | undefined
  readonly before?: number | undefined
  readonly limit: number
}

export interface CheckWriteInput {
  readonly repo: string
  readonly path: string
  readonly session: string
}

export interface ProposeContextInput {
  readonly slug?: string | undefined
  readonly seq?: number | undefined
  readonly title: string
  readonly content: string
}

export interface WorkspaceServiceDependencies {
  readonly store: WorkspaceStore
  readonly contextStore: ContextStore
  readonly contexts: ContextService
  readonly clock: Clock
  readonly newId: (prefix: 'ws' | 'claim') => string
  readonly events: WorkspaceEvents
  /** Notification Teams des questions (`NoopQuestionNotifier` sans réseau). */
  readonly notifier: QuestionNotifier
  /** Chiffrement du webhook au repos ; null : aucun webhook ne peut être enregistré. */
  readonly cipher: Cipher | null
  /** Origine de l'UI : seul lien des notifications (`MNEMO_WEB_ORIGIN`). */
  readonly webOrigin: string
  readonly logger: Logger
}

function systemEntry(source: SystemSource, body: string, files: readonly string[] = []): NewEntry {
  return {
    kind: 'system',
    body,
    files,
    author: { system: source },
    redactions: 0,
    suspicious: false,
  }
}

function releasedEntry(claim: Claim): NewEntry {
  return systemEntry(
    'claim',
    `${claim.holder.sessionLabel} a libéré ${claim.area} (${claim.repo}).`,
  )
}

function minutesUntil(iso: string, now: Date): number {
  return Math.max(0, Math.round((Date.parse(iso) - now.getTime()) / 60_000))
}

export class WorkspaceService {
  private readonly store: WorkspaceStore
  private readonly contextStore: ContextStore
  private readonly contexts: ContextService
  private readonly clock: Clock
  private readonly newId: (prefix: 'ws' | 'claim') => string
  private readonly events: WorkspaceEvents
  private readonly notifier: QuestionNotifier
  private readonly cipher: Cipher | null
  private readonly webOrigin: string
  private readonly logger: Logger
  /** Dernier blocage journalisé par (claim, session) : évite d'inonder le journal. */
  private readonly lastBlockedWrite = new Map<string, number>()
  /** Notifications en cours d'envoi (jamais attendues par la publication). */
  private readonly pendingNotifications = new Set<Promise<void>>()
  /** Arrêt en cours (`stopNotifications`) : plus aucun envoi ne part. */
  private notificationsStopped = false

  constructor(deps: WorkspaceServiceDependencies) {
    this.store = deps.store
    this.contextStore = deps.contextStore
    this.contexts = deps.contexts
    this.clock = deps.clock
    this.newId = deps.newId
    this.events = deps.events
    this.notifier = deps.notifier
    this.cipher = deps.cipher
    this.webOrigin = deps.webOrigin
    this.logger = deps.logger
  }

  // ── Lecture ────────────────────────────────────────────────────────────────

  async list(viewer: Viewer, filter: WorkspaceListFilter): Promise<WorkspaceList> {
    const now = this.clock.now()
    const rows = await this.store.listForMember(viewer.userId, now)
    const items = rows.map(({ workspace, participantsLastSeen, activeClaimCount }) => ({
      workspace,
      displayStatus: deriveWorkspaceStatus(workspace, now),
      activeSessions: participantsLastSeen.filter((at) => isSessionActive(at, now)).length,
      sessionCount: participantsLastSeen.length,
      claimCount: workspace.status === 'open' ? activeClaimCount : 0,
    }))
    const open = items.filter((item) => item.workspace.status === 'open').length
    return {
      items: filter === 'all' ? items : items.filter((item) => item.workspace.status === filter),
      counts: { open, closed: items.length - open, all: items.length },
    }
  }

  /**
   * Questions sans réponse des workspaces OUVERTS (Inactifs compris) dont l'utilisateur est membre,
   * la plus ancienne d'abord (accueil « À traiter ») : les `OPEN_QUESTION_LIMIT` premières et le total.
   */
  async openQuestions(viewer: Viewer): Promise<OpenQuestionList> {
    const rows = await this.store.listForMember(viewer.userId, this.clock.now())
    const byId = new Map(
      rows
        .filter(({ workspace }) => workspace.status === 'open')
        .map(({ workspace }) => [workspace.id, workspace]),
    )
    const questions = await this.store.openQuestionsIn([...byId.keys()])
    const all: OpenQuestion[] = questions
      .flatMap((entry) => {
        const workspace = byId.get(entry.workspaceId)
        return workspace === undefined
          ? []
          : [{ workspace: { slug: workspace.slug, title: workspace.title }, entry }]
      })
      .sort((a, b) => compareOpenQuestions(a.entry, b.entry))
    return { items: all.slice(0, OPEN_QUESTION_LIMIT), total: all.length }
  }

  /**
   * Compteur de la navigation : questions ouvertes des workspaces donnés, ceux que `list(viewer,
   * 'open')` vient de lire (membre, ouverts) : la vue d'ensemble ne relit pas `listForMember`.
   */
  async countOpenQuestionsIn(items: WorkspaceList['items']): Promise<number> {
    return this.store.countOpenQuestions(
      items
        .filter(({ workspace }) => workspace.status === 'open')
        .map(({ workspace }) => workspace.id),
    )
  }

  /** @throws WorkspaceNotFoundError, WorkspaceForbiddenError */
  async get(viewer: Viewer, slug: string): Promise<WorkspaceDetail> {
    return this.detail(viewer, await this.access(viewer, slug))
  }

  async claims(viewer: Viewer, slug: string): Promise<readonly Claim[]> {
    const { workspace } = await this.access(viewer, slug)
    return this.store.activeClaims(workspace.id, this.clock.now())
  }

  async readEntries(viewer: Viewer, slug: string, input: EntriesInput): Promise<EntryPage> {
    const { workspace } = await this.access(viewer, slug)
    const limit = Math.min(Math.max(1, input.limit), ENTRY_PAGE_MAX)
    const since = input.since ?? 1
    const slice = await this.store.readEntries(
      workspace.id,
      input.before === undefined ? { since, limit } : { before: input.before, limit },
    )
    const last = slice.entries.at(-1)
    return {
      entries: slice.entries,
      nextSeq: last === undefined ? since : last.seq + 1,
      hasMore: slice.hasMore,
    }
  }

  /** Entrées depuis `since`, plafonnées en tokens, au format « données attribuées ». */
  async delta(viewer: Viewer, slug: string, since: number, budgetTokens: number): Promise<Delta> {
    const { workspace } = await this.access(viewer, slug)
    const { entries } = await this.store.readEntries(workspace.id, { since, limit: ENTRY_PAGE_MAX })
    return buildDelta({ slug, since, entries }, budgetTokens)
  }

  /** Résumé plafonné (≈ 1 500 tokens) d'un workspace, et le curseur qui le suit. */
  async digest(viewer: Viewer, slug: string): Promise<{ text: string; cursor: number }> {
    return this.buildDigest(viewer, await this.access(viewer, slug))
  }

  // ── Cycle de vie ───────────────────────────────────────────────────────────

  /** @throws WorkspaceRuleError (slug pris, titre vide, secret, contexte inconnu) */
  async create(viewer: Viewer, input: CreateWorkspaceInput): Promise<WorkspaceDetail> {
    const title = input.title.trim()
    const goal = input.goal.trim()
    if (title === '') throw new WorkspaceRuleError('title-empty')
    if (containsSecret(title) || containsSecret(goal)) {
      throw new WorkspaceRuleError('secret-in-metadata')
    }
    const linkedContextIds = await this.checkLinkedContexts(viewer, input.linkedContextIds)
    const notifyWebhookEncrypted = this.sealWebhook(input.notifyWebhook ?? null)
    const now = this.clock.now()
    const at = now.toISOString()
    const name = await this.nameOf(viewer)
    const workspace: Workspace = {
      id: this.newId('ws'),
      slug: input.slug,
      title,
      goal,
      status: 'open',
      repos: [...new Set(input.repos)],
      linkedContextIds,
      createdBy: viewer.userId,
      createdAt: at,
      lastActivityAt: at,
      closedAt: null,
    }
    const created = await this.store.create({
      workspace,
      creator: viewer.userId,
      entry: systemEntry('lifecycle', `Workspace créé par ${name}.`),
      notifyWebhookEncrypted,
    })
    if (!created) throw new WorkspaceRuleError('slug-taken')
    return this.get(viewer, input.slug)
  }

  /** Ferme le workspace : claims libérés, lecture seule. @throws WorkspaceClosedError */
  async close(viewer: Viewer, slug: string): Promise<WorkspaceDetail> {
    const record = await this.writable(viewer, slug)
    const name = await this.nameOf(viewer)
    const entry = await this.store.close(
      record.workspace.id,
      viewer.userId,
      this.clock.now(),
      systemEntry('lifecycle', `Workspace fermé par ${name} : lecture seule, claims libérés.`),
    )
    if (entry === null) throw new WorkspaceClosedError(slug)
    await this.notify(record)
    return this.get(viewer, slug)
  }

  /**
   * Supprime un workspace fermé (tout membre, comme la fermeture) : journal, membres et contextes liés
   * disparaissent, les missions closes rattachées sont détachées. Une session encore rattachée reçoit
   * 404 à sa prochaine synchronisation.
   * @throws WorkspaceRuleError `workspace-open` | `workspace-has-live-missions`
   */
  async delete(viewer: Viewer, slug: string): Promise<{ readonly slug: string }> {
    const record = await this.access(viewer, slug)
    const memberIds = await this.store.memberIds(record.workspace.id)
    const result = await this.store.delete(record.workspace.id)
    switch (result.kind) {
      case 'not-found':
        throw new WorkspaceNotFoundError(slug)
      case 'refused':
        throw new WorkspaceRuleError(result.verdict.reason)
      case 'deleted':
        this.events.emit({ slug, memberIds })
        return { slug }
    }
  }

  /**
   * Réglages d'un workspace ouvert (tout membre, humain : la route est hors du canal agent et du MCP).
   * Le changement est journalisé, sans l'URL.
   * @throws WorkspaceRuleError `notify-webhook-invalid` | `notify-webhook-unavailable`,
   * WorkspaceClosedError
   */
  async updateSettings(
    viewer: Viewer,
    slug: string,
    input: UpdateWorkspaceInput,
  ): Promise<WorkspaceDetail> {
    const record = await this.writable(viewer, slug)
    const encrypted = this.sealWebhook(input.notifyWebhook)
    const result = await this.store.setNotifyWebhook(record.workspace.id, encrypted)
    if (result === 'not-found') throw new WorkspaceNotFoundError(slug)
    if (result === 'closed') throw new WorkspaceClosedError(slug)
    const name = await this.nameOf(viewer)
    await this.append(
      record,
      systemEntry(
        'lifecycle',
        encrypted === null
          ? `${name} a retiré la notification Teams des questions.`
          : `${name} a configuré la notification Teams des questions.`,
      ),
      null,
    )
    return this.get(viewer, slug)
  }

  /**
   * « Envoyer un test » (membre, humain) : un message vers le webhook enregistré. Un échec d'envoi
   * n'est pas une erreur : `delivered: false`, journalisé sans l'URL.
   * @throws WorkspaceRuleError `notify-webhook-missing`
   */
  async sendTestNotification(
    viewer: Viewer,
    slug: string,
  ): Promise<{ readonly delivered: boolean }> {
    const { workspace } = await this.access(viewer, slug)
    const encrypted = await this.store.notifyWebhookOf(workspace.id)
    if (encrypted === null) throw new WorkspaceRuleError('notify-webhook-missing')
    try {
      await this.deliver(encrypted, testNotification(workspace, this.webOrigin))
      return { delivered: true }
    } catch (error) {
      this.logNotificationFailure(workspace.slug, null, error)
      return { delivered: false }
    }
  }

  /**
   * Maintenance après une rotation de `MNEMO_ENCRYPTION_KEY` : chaque webhook encore chiffré avec
   * une ancienne clé l'est de nouveau avec la clé courante (comme les refresh tokens). Un webhook
   * illisible par toutes les clés est compté, jamais effacé : ses envois échouent jusqu'à ce qu'un
   * membre recolle l'URL. Rien n'est journalisé de l'URL.
   */
  async rotateNotifyWebhooks(): Promise<{
    readonly rotated: number
    readonly unreadable: number
  }> {
    const cipher = this.cipher
    if (cipher === null) return { rotated: 0, unreadable: 0 }
    let rotated = 0
    let unreadable = 0
    for (const { workspaceId, encrypted } of await this.store.listNotifyWebhooks()) {
      if (cipher.isCurrent(encrypted)) continue
      let next: string
      try {
        next = cipher.encrypt(cipher.decrypt(encrypted))
      } catch {
        unreadable += 1
        continue
      }
      if (await this.store.replaceNotifyWebhook(workspaceId, encrypted, next)) rotated += 1
    }
    return { rotated, unreadable }
  }

  /**
   * Arrêt du serveur : plus aucun envoi ne part, et ceux en cours sont attendus au plus `graceMs`
   * (un envoi seul peut durer 15 s : essai, `Retry-After`, nouvel essai), pour rester sous le délai
   * d'arrêt du conteneur. Un envoi encore en cours est perdu (pas d'outbox). Ne lève jamais.
   */
  async stopNotifications(graceMs: number): Promise<void> {
    this.notificationsStopped = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs)
    })
    await Promise.race([Promise.allSettled([...this.pendingNotifications]), deadline])
    clearTimeout(timer)
    if (this.pendingNotifications.size > 0) {
      this.logger.info('workspace.notifications_abandoned', {
        count: this.pendingNotifications.size,
      })
    }
  }

  /** Attend les notifications en cours (tests, arrêt). Ne lève jamais. */
  async settleNotifications(): Promise<void> {
    while (this.pendingNotifications.size > 0) {
      await Promise.allSettled([...this.pendingNotifications])
    }
  }

  /** Tout membre peut inviter. @throws WorkspaceRuleError('unknown-user') */
  async inviteMember(viewer: Viewer, slug: string, userId: string): Promise<WorkspaceDetail> {
    const record = await this.writable(viewer, slug)
    const invitedName = await this.store.userName(userId)
    if (invitedName === null) throw new WorkspaceRuleError('unknown-user')
    const invited = toUserId(userId)
    if (!(await this.store.isMember(record.workspace.id, invited))) {
      const now = this.clock.now()
      await this.store.addMember(record.workspace.id, invited, now)
      const name = await this.nameOf(viewer)
      await this.append(record, systemEntry('lifecycle', `${name} a invité ${invitedName}.`), null)
    }
    return this.get(viewer, slug)
  }

  /** Ferme les workspaces sans activité depuis 30 jours et purge les claims expirés. */
  async closeIdleWorkspaces(): Promise<{ closed: number; purgedClaims: number }> {
    const now = this.clock.now()
    const purgedClaims = await this.store.purgeExpiredClaims(now, (claim) =>
      this.expiredEntry(claim),
    )
    const idle = await this.store.listIdleOpen(new Date(now.getTime() - WORKSPACE_AUTO_CLOSE_MS))
    let closed = 0
    for (const workspace of idle) {
      const entry = await this.store.close(
        workspace.id,
        null,
        now,
        systemEntry('lifecycle', 'Workspace fermé automatiquement après 30 jours sans activité.'),
      )
      if (entry !== null) closed += 1
    }
    return { closed, purgedClaims }
  }

  // ── Journal des missions (port MissionJournal) ─────────────────────────────

  /**
   * Workspace auquel rattacher une mission : membre, et ouvert.
   * @throws WorkspaceNotFoundError, WorkspaceForbiddenError, WorkspaceClosedError
   */
  async resolveForMission(viewer: Viewer, slug: string): Promise<{ readonly id: string }> {
    const { workspace } = await this.writable(viewer, slug)
    return { id: workspace.id }
  }

  /** L'utilisateur est-il membre du workspace (journal des missions : texte libre ou non) ? */
  isMissionJournalMember(workspaceId: string, userId: string): Promise<boolean> {
    return this.store.isMember(workspaceId, toUserId(userId))
  }

  /**
   * Entrée `system/mission` d'une mission rattachée, scannée comme toute entrée (le titre est une
   * donnée libre). @throws WorkspaceNotFoundError, WorkspaceClosedError
   */
  async recordMission(workspaceId: string, line: string): Promise<void> {
    const record = await this.store.findById(workspaceId)
    if (record === null) throw new WorkspaceNotFoundError(workspaceId)
    const scanned = redactEntry(line)
    await this.append(
      record,
      {
        ...systemEntry('mission', scanned.body),
        redactions: scanned.redactions,
        suspicious: scanned.suspicious,
      },
      null,
    )
  }

  // ── Sessions ───────────────────────────────────────────────────────────────

  /** Crée ou rafraîchit le participant et renvoie le résumé plafonné. @throws WorkspaceClosedError */
  async join(viewer: Viewer, slug: string, input: SessionInput): Promise<JoinResult> {
    const record = await this.writable(viewer, slug)
    const digest = await this.buildDigest(viewer, record)
    const { participant } = await this.store.touchParticipant(
      record.workspace.id,
      sessionKey(viewer, input),
      this.clock.now(),
      digest.cursor,
    )
    return {
      workspace: record.workspace,
      participant: this.view(participant),
      digest: digest.text,
      cursor: digest.cursor,
    }
  }

  /** `lastSeenAt`, curseur, et prolongation des claims de la session. */
  async heartbeat(
    viewer: Viewer,
    slug: string,
    input: SessionInput & { readonly cursor?: number | undefined },
  ): Promise<HeartbeatResult> {
    const record = await this.writable(viewer, slug)
    const { participant, extendedClaims } = await this.store.touchParticipant(
      record.workspace.id,
      sessionKey(viewer, input),
      this.clock.now(),
      input.cursor ?? null,
    )
    return { lastSeenAt: participant.lastSeenAt, extendedClaims }
  }

  /**
   * Hook UserPromptSubmit : delta plafonné (≈ 800 tokens) depuis `since`, et heartbeat de la session
   * avec le curseur qui suit le delta. Un seul aller-retour par prompt.
   */
  async sync(
    viewer: Viewer,
    slug: string,
    input: SessionInput & { readonly since: number },
  ): Promise<SyncResult> {
    const record = await this.writable(viewer, slug)
    const { entries } = await this.store.readEntries(record.workspace.id, {
      since: input.since,
      limit: ENTRY_PAGE_MAX,
    })
    const delta = buildDelta({ slug, since: input.since, entries }, DELTA_BUDGET_TOKENS)
    await this.store.touchParticipant(
      record.workspace.id,
      sessionKey(viewer, input),
      this.clock.now(),
      delta.nextSeq,
    )
    return {
      text: delta.text,
      count: delta.entries.length,
      nextSeq: delta.nextSeq,
      remaining: delta.remaining,
    }
  }

  /** Entrée d'une session ou d'un humain (`ui`), scannée. @throws WorkspaceRuleError, WorkspaceClosedError */
  async postEntry(viewer: Viewer, slug: string, input: PostEntryInput): Promise<WorkspaceEntry> {
    const record = await this.writable(viewer, slug)
    if (input.body.trim() === '') throw new WorkspaceRuleError('entry-empty')
    if (input.body.length > ENTRY_MAX_LENGTH) throw new WorkspaceRuleError('entry-too-long')
    const replyTo = input.replyTo ?? null
    // Les entrées sont immuables : la question lue ici existe encore à l'insertion (clé étrangère).
    const target =
      replyTo === null ? null : await this.store.entryKind(record.workspace.id, replyTo)
    const violation = reviewReply(input.kind, replyTo, target === null ? null : { kind: target })
    if (violation !== null) throw new WorkspaceRuleError(violation)
    const scanned = redactEntry(input.body, input.files)
    // Comme pour un claim : sans repo explicite, celui que la session a déclaré à son join (une
    // passation postée après `/mnemo:leave` garde ainsi son repo). L'UI n'en a pas.
    const repo =
      input.repo ??
      (input.session === UI_SESSION_LABEL
        ? null
        : await this.sessionRepo(viewer, record, input.session))
    const session = sessionKey(viewer, { session: input.session, repo })
    const entry = await this.append(
      record,
      {
        kind: input.kind,
        body: scanned.body,
        files: scanned.files,
        author: session,
        redactions: scanned.redactions,
        suspicious: scanned.suspicious,
        replyTo,
      },
      session,
    )
    if (entry.kind === 'question' && record.notifyWebhookConfigured) {
      this.notifyQuestion(record, entry)
    }
    return entry
  }

  // ── Claims ─────────────────────────────────────────────────────────────────

  /**
   * @throws ClaimConflictError (avec le claim existant), WorkspaceRuleError ('area-invalid',
   * 'repo-required', 'repo-not-in-workspace')
   */
  async acquireClaim(viewer: Viewer, slug: string, input: ClaimInput): Promise<Claim> {
    const record = await this.writable(viewer, slug)
    const normalized = normalizeArea(input.area)
    if ('violation' in normalized) throw new WorkspaceRuleError('area-invalid')
    const repo = await this.claimRepo(viewer, record, input.session, input.repo)
    const ttlMinutes = input.ttlMinutes ?? CLAIM_TTL_DEFAULT_MINUTES
    const session = sessionKey(viewer, { session: input.session, repo })
    const now = this.clock.now()
    const result = await this.store.acquireClaim({
      workspaceId: record.workspace.id,
      id: this.newId('claim'),
      session,
      repo,
      area: normalized.area,
      ttlMinutes,
      at: now,
      announce: (claim) =>
        systemEntry(
          'claim',
          `${claim.holder.sessionLabel} a réservé ${claim.area} (${claim.repo}) pour ${ttlMinutes} min.`,
        ),
      expired: (claim) => this.expiredEntry(claim),
    })
    switch (result.kind) {
      case 'closed':
        throw new WorkspaceClosedError(slug)
      case 'conflict':
        throw new ClaimConflictError(result.claim)
      case 'acquired':
      case 'renewed':
        await this.store.touchParticipant(record.workspace.id, session, now, null)
        if (result.kind === 'acquired') await this.notify(record)
        return result.claim
    }
  }

  /** Libération par la session détentrice (par zone, ou toutes ses zones du repo). */
  async releaseClaims(
    viewer: Viewer,
    slug: string,
    input: ReleaseInput,
  ): Promise<readonly Claim[]> {
    const record = await this.writable(viewer, slug)
    const session = sessionKey(viewer, { session: input.session, repo: input.repo })
    let area: string | null = null
    if (input.area !== undefined) {
      const normalized = normalizeArea(input.area)
      if ('violation' in normalized) throw new WorkspaceRuleError('area-invalid')
      area = normalized.area
    }
    const now = this.clock.now()
    const mine = (await this.store.activeClaims(record.workspace.id, now)).filter(
      (claim) =>
        isSameSession(claim.holder, session) &&
        (input.repo === null || claim.repo === input.repo) &&
        (area === null || claim.area === area),
    )
    if (area !== null && mine.length === 0) throw new WorkspaceRuleError('unknown-claim')
    const released: Claim[] = []
    for (const claim of mine) {
      const result = await this.store.releaseClaim({
        workspaceId: record.workspace.id,
        claimId: claim.id,
        holder: session,
        at: now,
        announce: (held) => releasedEntry(held),
      })
      if (result.kind === 'released') released.push(result.claim)
    }
    if (released.length > 0) await this.notify(record)
    return released
  }

  /** Libération par identifiant, par la session détentrice. @throws WorkspaceRuleError */
  async releaseClaim(
    viewer: Viewer,
    slug: string,
    claimId: string,
    session: string,
  ): Promise<Claim> {
    const record = await this.writable(viewer, slug)
    const result = await this.store.releaseClaim({
      workspaceId: record.workspace.id,
      claimId,
      holder: { userId: viewer.userId, sessionLabel: session, repo: null },
      at: this.clock.now(),
      announce: (held) => releasedEntry(held),
    })
    return this.releasedOrThrow(record, slug, result)
  }

  /**
   * Libération FORCÉE par un humain, depuis l'UI : l'entrée système prévient la session détentrice
   * (elle la reçoit dans son prochain delta).
   */
  async forceReleaseClaim(viewer: Viewer, slug: string, claimId: string): Promise<Claim> {
    const record = await this.writable(viewer, slug)
    const name = await this.nameOf(viewer)
    const result = await this.store.releaseClaim({
      workspaceId: record.workspace.id,
      claimId,
      holder: null,
      at: this.clock.now(),
      announce: (held) =>
        systemEntry(
          'claim',
          `${name} a libéré de force ${held.area} (${held.repo}), réservé par ${held.holder.sessionLabel}. ` +
            `${held.holder.sessionLabel} : vérifier l’état de la zone avant d’y écrire à nouveau.`,
        ),
    })
    return this.releasedOrThrow(record, slug, result)
  }

  /**
   * Le hook PreToolUse demande s'il peut écrire ce fichier. Lecture seule et indexée, sauf en cas de
   * blocage : une entrée `system/hook` est alors journalisée (au plus une fois par 5 min par claim et
   * session). Un workspace fermé n'a plus de claim : l'écriture est permise.
   */
  async checkWrite(
    viewer: Viewer,
    slug: string,
    input: CheckWriteInput,
  ): Promise<CheckWriteResult> {
    const record = await this.access(viewer, slug)
    const path = normalizeRepoPath(input.path)
    if (path === null) throw new WorkspaceRuleError('path-invalid')
    if (record.workspace.status === 'closed') return { allowed: true, holder: null, claim: null }
    const now = this.clock.now()
    const claims = await this.store.opposableClaims(
      record.workspace.id,
      input.repo,
      { userId: viewer.userId, sessionLabel: input.session },
      now,
    )
    const claim = claims.find((candidate) => claimCovers(candidate, input.repo, path))
    if (!claim) return { allowed: true, holder: null, claim: null }
    await this.recordBlockedWrite(record, claim, input.session, path, now)
    return { allowed: false, holder: claim.holder, claim }
  }

  // ── Passerelle vers les contextes ──────────────────────────────────────────

  /**
   * Crée un BROUILLON de contexte (portée personnelle) depuis une entrée ou un texte libre. Jamais
   * publié : seul un humain publie, après relecture et scan.
   */
  async proposeContext(viewer: Viewer, input: ProposeContextInput): Promise<ContextDetail> {
    let origin = 'une session Claude Code'
    if (input.slug !== undefined) {
      const { workspace } = await this.access(viewer, input.slug)
      origin = `le workspace ${workspace.slug}`
      if (input.seq !== undefined) {
        const { entries } = await this.store.readEntries(workspace.id, {
          since: input.seq,
          limit: 1,
        })
        if (entries[0]?.seq !== input.seq) throw new WorkspaceRuleError('unknown-entry')
        origin = `l’entrée #${input.seq} du workspace ${workspace.slug}`
      }
    }
    const leaf = slugify(input.title).slice(0, 60).replace(/-+$/, '') || 'proposition'
    const base = `propositions/${leaf}`
    const description = `Proposé depuis ${origin}, à relire avant publication.`.slice(0, 160)
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      try {
        return await this.contexts.create(viewer, {
          title: input.title.trim(),
          slug: attempt === 1 ? base : `${base}-${attempt}`,
          description,
          collectionId: null,
          tags: [],
          scope: { kind: 'personal', owner: viewer.userId },
          content: input.content,
          versionNote: `Proposé depuis ${origin}`,
        })
      } catch (error) {
        if (!(error instanceof DraftRejectedError) || !error.reasons.includes('slug-taken')) {
          throw error
        }
      }
    }
    throw new DraftRejectedError(['slug-taken'])
  }

  // ── Interne ────────────────────────────────────────────────────────────────

  /**
   * Repo d'un claim. Absent, c'est celui que la session a déclaré à son join (déduit du remote git
   * par le plugin) : un repo retapé par le modèle peut être faux, et le claim
   * ne protégerait alors rien. Un repo hors du workspace (s'il en déclare) est refusé.
   */
  private async claimRepo(
    viewer: Viewer,
    record: WorkspaceRecord,
    sessionLabel: string,
    explicit: string | undefined,
  ): Promise<string> {
    const repo = explicit ?? (await this.sessionRepo(viewer, record, sessionLabel))
    if (repo === null) throw new WorkspaceRuleError('repo-required')
    const { repos } = record.workspace
    if (repos.length > 0 && !repos.includes(repo)) {
      throw new WorkspaceRuleError('repo-not-in-workspace')
    }
    return repo
  }

  /** Repo déclaré par la session à son join (participant), ou null. */
  private async sessionRepo(
    viewer: Viewer,
    record: WorkspaceRecord,
    sessionLabel: string,
  ): Promise<string | null> {
    const participant = (await this.store.participants(record.workspace.id)).find(
      ({ session }) => session.userId === viewer.userId && session.sessionLabel === sessionLabel,
    )
    return participant?.session.repo ?? null
  }

  /** @throws WorkspaceNotFoundError, WorkspaceForbiddenError */
  private async access(viewer: Viewer, slug: string): Promise<WorkspaceRecord> {
    const record = await this.store.findBySlug(slug)
    if (!record) throw new WorkspaceNotFoundError(slug)
    if (!(await this.store.isMember(record.workspace.id, viewer.userId))) {
      throw new WorkspaceForbiddenError(slug)
    }
    return record
  }

  /** Accès en écriture : membre, et workspace ouvert. */
  private async writable(viewer: Viewer, slug: string): Promise<WorkspaceRecord> {
    const record = await this.access(viewer, slug)
    if (record.workspace.status === 'closed') throw new WorkspaceClosedError(slug)
    return record
  }

  private async append(
    record: WorkspaceRecord,
    entry: NewEntry,
    session: SessionKey | null,
  ): Promise<WorkspaceEntry> {
    const now = this.clock.now()
    const result = await this.store.appendEntry(
      record.workspace.id,
      entry,
      now,
      session === null ? null : { session, at: now },
    )
    if (result.kind === 'closed') throw new WorkspaceClosedError(record.workspace.slug)
    await this.notify(record)
    return result.entry
  }

  /**
   * Chiffre une URL de webhook revue par le domaine ; null ou vide : aucun webhook.
   * @throws WorkspaceRuleError `notify-webhook-invalid` | `notify-webhook-unavailable`
   */
  private sealWebhook(raw: string | null): string | null {
    if (raw === null || raw.trim() === '') return null
    const review = reviewNotifyWebhook(raw)
    if (!review.ok) throw new WorkspaceRuleError('notify-webhook-invalid')
    if (this.cipher === null) throw new WorkspaceRuleError('notify-webhook-unavailable')
    return this.cipher.encrypt(review.url)
  }

  /** Déchiffre, revoit de nouveau l'URL (SSRF) puis envoie. @throws NotificationDeliveryError */
  private async deliver(encrypted: string, message: NotificationMessage): Promise<void> {
    let url: string
    try {
      if (this.cipher === null) throw new NotificationDeliveryError('invalid-url')
      url = this.cipher.decrypt(encrypted)
    } catch {
      throw new NotificationDeliveryError('invalid-url')
    }
    const review = reviewNotifyWebhook(url)
    if (!review.ok) throw new NotificationDeliveryError('invalid-url')
    await this.notifier.notify(review.url, adaptiveCardMessage(message))
  }

  /**
   * Notification Teams d'une question, en tâche de fond : la publication ne l'attend jamais et n'échoue
   * jamais à cause d'elle. Un échec est journalisé (sans l'URL) et signalé au journal du workspace.
   */
  private notifyQuestion(record: WorkspaceRecord, entry: WorkspaceEntry): void {
    const { workspace } = record
    if (this.notificationsStopped) {
      this.logger.info('workspace.notification_skipped', { slug: workspace.slug, seq: entry.seq })
      return
    }
    const run = (async () => {
      try {
        const encrypted = await this.store.notifyWebhookOf(workspace.id)
        if (encrypted === null) return
        await this.deliver(encrypted, questionNotification(workspace, entry, this.webOrigin))
      } catch (error) {
        this.logNotificationFailure(workspace.slug, entry.seq, error)
        await this.append(
          record,
          systemEntry(
            'notification',
            `Notification Teams non envoyée pour la question #${entry.seq}.`,
          ),
          null,
        ).catch((appendError: unknown) => {
          this.logger.error('workspace.notification_entry_failed', {
            slug: workspace.slug,
            seq: entry.seq,
            error: appendError instanceof Error ? appendError.name : 'unknown',
          })
        })
      }
    })()
    this.pendingNotifications.add(run)
    void run.finally(() => this.pendingNotifications.delete(run))
  }

  /** Jamais l'URL ni le message d'une erreur inconnue : la raison, le statut, le nom de l'erreur. */
  private logNotificationFailure(slug: string, seq: number | null, error: unknown): void {
    this.logger.error('workspace.notification_failed', {
      slug,
      seq,
      reason: error instanceof NotificationDeliveryError ? error.reason : 'unknown',
      status: error instanceof NotificationDeliveryError ? error.status : null,
      error: error instanceof Error ? error.name : 'unknown',
    })
  }

  private async notify(record: WorkspaceRecord): Promise<void> {
    this.events.emit({
      slug: record.workspace.slug,
      memberIds: await this.store.memberIds(record.workspace.id),
    })
  }

  private expiredEntry(claim: Claim): NewEntry {
    return systemEntry(
      'claim',
      `Le claim de ${claim.holder.sessionLabel} sur ${claim.area} (${claim.repo}) a expiré : la zone est libre.`,
    )
  }

  private async recordBlockedWrite(
    record: WorkspaceRecord,
    claim: Claim,
    session: string,
    path: string,
    now: Date,
  ): Promise<void> {
    const key = `${claim.id}\u0000${claim.workspaceId}\u0000${session}`
    const last = this.lastBlockedWrite.get(key)
    if (last !== undefined && now.getTime() - last < BLOCKED_WRITE_DEDUP_MS) return
    this.lastBlockedWrite.set(key, now.getTime())
    for (const [known, at] of this.lastBlockedWrite) {
      if (now.getTime() - at >= BLOCKED_WRITE_DEDUP_MS) this.lastBlockedWrite.delete(known)
    }
    await this.append(
      record,
      systemEntry(
        'hook',
        `Écriture bloquée : la session ${session} a tenté de modifier ${path}, dans une zone réservée par ` +
          `${claim.holder.sessionLabel} (${claim.area}, expire dans ${minutesUntil(claim.expiresAt, now)} min).`,
        [path],
      ),
      null,
    )
  }

  private async releasedOrThrow(
    record: WorkspaceRecord,
    slug: string,
    result: ReleaseClaimResult,
  ): Promise<Claim> {
    switch (result.kind) {
      case 'closed':
        throw new WorkspaceClosedError(slug)
      case 'not-found':
        throw new WorkspaceRuleError('unknown-claim')
      case 'not-holder':
        throw new WorkspaceRuleError('not-claim-holder')
      case 'released':
        await this.notify(record)
        return result.claim
    }
  }

  private view(participant: Participant): ParticipantView {
    return { ...participant, active: isSessionActive(participant.lastSeenAt, this.clock.now()) }
  }

  private async nameOf(viewer: Viewer): Promise<string> {
    return (await this.store.userName(viewer.userId)) ?? viewer.userId
  }

  /** Contextes liés publiés et visibles, sans doublon. @throws WorkspaceRuleError */
  private async checkLinkedContexts(viewer: Viewer, ids: readonly string[]): Promise<ContextId[]> {
    const checked = await checkLinkedContexts(this.contextStore, viewer, ids)
    if (checked === null) throw new WorkspaceRuleError('unknown-context')
    return checked
  }

  private linkedContexts(viewer: Viewer, workspace: Workspace): Promise<LinkedContext[]> {
    return resolveLinkedContexts(this.contextStore, viewer, workspace.linkedContextIds)
  }

  private async detail(viewer: Viewer, record: WorkspaceRecord): Promise<WorkspaceDetail> {
    const { workspace } = record
    const now = this.clock.now()
    const [members, participants, claims, linkedContexts, entryCounts, open] = await Promise.all([
      this.store.listMembers(workspace.id),
      this.store.participants(workspace.id),
      this.store.activeClaims(workspace.id, now),
      this.linkedContexts(viewer, workspace),
      this.store.entryCounts(workspace.id),
      this.store.openQuestionsIn([workspace.id]),
    ])
    return {
      workspace,
      displayStatus: deriveWorkspaceStatus(workspace, now),
      createdByName: record.createdByName,
      closedByName: record.closedByName,
      members,
      participants: participants.map((participant) => this.view(participant)),
      claims,
      linkedContexts,
      entryCount: Object.values(entryCounts).reduce((sum, value) => sum + value, 0),
      entryCounts,
      openQuestions: open,
      resolvedQuestionCount: entryCounts.question - open.length,
      notifyWebhookConfigured: record.notifyWebhookConfigured,
    }
  }

  private async buildDigest(
    viewer: Viewer,
    record: WorkspaceRecord,
  ): Promise<{ text: string; cursor: number }> {
    const { workspace } = record
    const now = this.clock.now()
    const [recentEntries, decisions, activeClaims, linkedContexts, open] = await Promise.all([
      this.store.latestEntries(workspace.id, null, DIGEST_RECENT_ENTRIES),
      this.store.latestEntries(workspace.id, 'decision', DIGEST_DECISIONS),
      this.store.activeClaims(workspace.id, now),
      this.linkedContexts(viewer, workspace),
      this.store.openQuestionsIn([workspace.id]),
    ])
    const cursor = (recentEntries.at(-1)?.seq ?? 0) + 1
    return buildDigest(
      {
        slug: workspace.slug,
        title: workspace.title,
        goal: workspace.goal,
        status: workspace.status,
        createdByName: record.createdByName,
        linkedContexts: linkedContexts.map((context) => ({
          title: context.title,
          uri: resourceUri(context),
          version: context.version,
        })),
        activeClaims,
        recentEntries,
        decisions,
        openQuestionSeqs: open.map(({ seq }) => seq),
        cursor,
      },
      DIGEST_BUDGET_TOKENS,
    )
  }
}
