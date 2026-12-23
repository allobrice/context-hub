/**
 * Cas d'usage des Missions (SPEC §8), partagés par l'API REST (humains, UI) et le MCP (sessions).
 *
 * Le serveur fait autorité : chaque création ou modification est relue par `reviewMission` (gabarit,
 * taille, scan), chaque changement d'état passe par la `transition` du domaine, dans la transaction
 * du store. Le prompt d'une mission est une INSTRUCTION écrite par un tiers : la surface MCP le
 * rappelle à la session qui la prend.
 */
import { canUseRepo } from '@mnemo/domain/access/repoAccess.ts'
import { randomInt } from 'node:crypto'

import { slugify } from '@mnemo/domain/context/slug.ts'
import type { ContextId, Scope } from '@mnemo/domain/context/types.ts'
import {
  MissionBatchNotFoundError,
  MissionConflictError,
  MissionNotFoundError,
  MissionPrerequisitesUnstableError,
  MissionReservationError,
  MissionRuleError,
  MissionTransitionError,
} from '@mnemo/domain/missions/errors.ts'
import { reviewDependencies } from '@mnemo/domain/missions/dependencies.ts'
import {
  createMission,
  type CreatorActor,
  type Transition,
} from '@mnemo/domain/missions/lifecycle.ts'
import {
  cleanChangedFiles,
  redactMissionResult,
  redactReason,
  reviewMission,
  reviewWorkspaceLink,
  type MissionContent,
} from '@mnemo/domain/missions/review.ts'
import { toFilterCounts } from '@mnemo/domain/missions/counts.ts'
import {
  MISSION_ARCHIVE_LIMIT,
  MISSION_FILTER_STATUSES,
  type InProgressMission,
  type Mission,
  type MissionBatch,
  type MissionBatchPurge,
  type MissionDetail,
  type MissionEvent,
  type MissionFilterCounts,
  type MissionActor,
  type MissionLinkedContext,
  type MissionList,
  type MissionQueueFilter,
  type MissionResult,
  type MissionView,
  type Priority,
  missionUserIds,
  promptTokens,
} from '@mnemo/domain/missions/types.ts'
import { toMissionView } from '@mnemo/domain/missions/view.ts'
import { checkLinkedContexts, resolveLinkedContexts } from '../contexts/linkedContexts.ts'
import type { SessionRef } from '@mnemo/domain/sessions/session.ts'

import type { Clock } from '../ports/Clock.ts'
import type { ContextStore } from '../ports/ContextStore.ts'
import type { Logger } from '../ports/Logger.ts'
import type { MissionJournal } from '../ports/MissionJournal.ts'
import type {
  ApplyCommand,
  ApplyResult,
  FoundPrerequisite,
  JobTransition,
  MissionStore,
  RenewResult,
  TakeResult,
  TakeTarget,
  UpdateResult,
} from '../ports/MissionStore.ts'
import type { SessionInput } from '../sessionKey.ts'
import type { Viewer } from '../viewer.ts'
import { MissionJournalWriter, type JournalTransition } from './missionJournalWriter.ts'
import { generateReservationToken, hashReservationToken } from './reservationToken.ts'

export type MissionScopeInput =
  | { readonly kind: 'personal' }
  | { readonly kind: 'team'; readonly team: string }
  | { readonly kind: 'project'; readonly repo: string }

export interface CreateMissionInput {
  readonly title: string
  readonly summary: string
  readonly prompt: string
  readonly priority: Priority
  readonly tags: readonly string[]
  readonly scope: MissionScopeInput
  readonly origin: { readonly label: string; readonly batchId: string | null }
  readonly codeRef: {
    readonly repo: string
    readonly commit: string
    readonly files: readonly string[]
  }
  readonly linkedContextIds: readonly string[]
  /** Slugs des prérequis : missions existantes du même lot (`reviewDependencies`). Défaut : aucun. */
  readonly dependsOn?: readonly string[]
  /** Slug du workspace où journaliser la mission (créateur membre, workspace ouvert). Défaut : aucun. */
  readonly workspace?: string | null
}

/** Compteurs du balayage, journalisés par la maintenance. */
export interface SweepCounts {
  /** Missions non prises arrivées à échéance. */
  readonly expired: number
  /** Réservations échues libérées. */
  readonly released: number
}

export interface UpdateMissionInput {
  readonly title?: string | undefined
  readonly summary?: string | undefined
  readonly prompt?: string | undefined
  readonly priority?: Priority | undefined
  readonly tags?: readonly string[] | undefined
  /** Lot, null pour l'en sortir ; absent : inchangé. */
  readonly batchId?: string | null | undefined
  readonly expectedUpdatedAt: string
}

export interface MissionListQuery {
  readonly filter: MissionQueueFilter
  readonly tags: readonly string[]
  readonly repo: string | null
  readonly batchId: string | null
}

/** Session qui agit sur la mission qu'elle tient : jeton remis par `take`. */
export interface HolderInput extends SessionInput {
  readonly token: string
}

/** Ce que reçoit la session qui prend une mission. */
export interface TakenMission {
  readonly mission: MissionView<InProgressMission>
  /** Jeton de réservation : à présenter pour `complete`, `drop`, `release`, `freshness`. */
  readonly token: string
  readonly promptTokens: number
  readonly linkedContexts: readonly MissionLinkedContext[]
}

export interface MissionServiceDependencies {
  readonly store: MissionStore
  readonly contextStore: ContextStore
  readonly clock: Clock
  /** Journal du workspace des missions rattachées. */
  readonly journal: MissionJournal
  /** Avertit d'une entrée de journal non écrite (identifiants seulement). */
  readonly logger: Logger
  readonly newId: () => string
  /** Jeton de réservation (tests : prévisible). */
  readonly newToken?: () => string
}

const SLUG_MAX_LENGTH = 60
const SLUG_ATTEMPTS = 10
/** Suffixes lisibles (`-2`, `-3`), puis aléatoires : un titre récurrent ne bloque jamais la création. */
const READABLE_SLUG_ATTEMPTS = 3
/** Relectures des prérequis changés pendant la création (chacune suit une transition réelle). */
const PREREQUISITE_REREADS = 5

/** Acteur d'une commande `apply` (le job n'en passe pas : il balaye dans le store). */
type HumanOrSession = Exclude<MissionActor, { readonly kind: 'job' }>

function slugCandidate(base: string, attempt: number): string {
  if (attempt === 1) return base
  if (attempt <= READABLE_SLUG_ATTEMPTS) return `${base}-${String(attempt)}`
  return `${base}-${randomInt(36 ** 4)
    .toString(36)
    .padStart(4, '0')}`
}

export class MissionService {
  private readonly store: MissionStore
  private readonly contextStore: ContextStore
  private readonly clock: Clock
  private readonly journal: MissionJournal
  private readonly journalWriter: MissionJournalWriter
  private readonly newId: () => string
  private readonly newToken: () => string

  constructor(dependencies: MissionServiceDependencies) {
    this.store = dependencies.store
    this.contextStore = dependencies.contextStore
    this.clock = dependencies.clock
    this.journal = dependencies.journal
    this.journalWriter = new MissionJournalWriter(dependencies.journal, dependencies.logger)
    this.newId = dependencies.newId
    this.newToken = dependencies.newToken ?? generateReservationToken
  }

  // ── Lecture ────────────────────────────────────────────────────────────────

  /** File de l'UI : missions, compteurs et facettes des menus. */
  async list(viewer: Viewer, query: MissionListQuery): Promise<MissionList> {
    const [queue, facets] = await Promise.all([
      this.queue(viewer, query),
      this.store.facets(viewer, query.batchId, MISSION_FILTER_STATUSES[query.filter]),
    ])
    return { ...queue, facets }
  }

  /** File sans les facettes (MCP `mission_list`, qui n'a pas de menus). */
  async queue(viewer: Viewer, query: MissionListQuery): Promise<Omit<MissionList, 'facets'>> {
    const { missions, statusCounts } = await this.store.list(viewer, {
      statuses: MISSION_FILTER_STATUSES[query.filter],
      tags: query.tags,
      repo: query.repo,
      batchId: query.batchId,
      archiveLimit: MISSION_ARCHIVE_LIMIT,
    })
    return { items: missions, counts: toFilterCounts(statusCounts) }
  }

  /** Compteur « À traiter » de la sidebar, sans charger les missions. */
  async todoCount(viewer: Viewer): Promise<number> {
    return (await this.filterCounts(viewer)).todo
  }

  /** Compteurs de chaque filtre de la file, sans filtre de tags, repo ni lot (sidebar). */
  async filterCounts(viewer: Viewer): Promise<MissionFilterCounts> {
    const { statusCounts } = await this.store.list(viewer, {
      statuses: [],
      tags: [],
      repo: null,
      batchId: null,
      archiveLimit: null,
    })
    return toFilterCounts(statusCounts)
  }

  /** Bloc « Origine » d'un lot. @throws MissionBatchNotFoundError */
  async batch(viewer: Viewer, batchId: string): Promise<MissionBatch> {
    const origin = await this.store.batchOrigin(viewer, batchId)
    if (origin === null) throw new MissionBatchNotFoundError(batchId)
    const total = Object.values(origin.counts).reduce((sum, count) => sum + count, 0)
    return { batchId, ...origin, total }
  }

  /**
   * Purge d'un lot clos : ses missions visibles sont supprimées, l'historique reste.
   *
   * Contrairement à `reject`, aucune entrée n'est écrite au journal d'un workspace rattaché : le lot
   * est clos, ses sessions ont fini, et `mission_events` (un `purged` par mission) garde la trace.
   *
   * Course rare : une création concurrente avec `dependsOn` vers une mission du lot, validée entre
   * la lecture et la suppression, fait échouer le DELETE (clé étrangère `RESTRICT`, 500). La
   * transaction est annulée en entier : rien n'est perdu, la purge peut être rejouée.
   * @throws MissionBatchNotFoundError lot sans mission visible
   * @throws MissionTransitionError `batch-not-closed` : une mission est encore vivante
   */
  async purgeBatch(viewer: Viewer, batchId: string): Promise<MissionBatchPurge> {
    const result = await this.store.purgeBatch({
      viewer,
      batchId,
      userId: viewer.userId,
      at: this.clock.now(),
    })
    switch (result.kind) {
      case 'purged':
        return { batchId, purged: result.events.length }
      case 'not-found':
        throw new MissionBatchNotFoundError(batchId)
      case 'refused':
        throw new MissionTransitionError({
          rejection: 'batch-not-closed',
          status: result.verdict.status,
          command: 'purge',
        })
    }
  }

  /** @throws MissionNotFoundError */
  async get(viewer: Viewer, slug: string): Promise<MissionDetail> {
    return this.detail(viewer, await this.find(viewer, slug))
  }

  // ── Création et modification ───────────────────────────────────────────────

  /** Création par un humain (UI) : prête directement. @throws MissionRuleError */
  createByHuman(viewer: Viewer, input: CreateMissionInput): Promise<MissionDetail> {
    return this.create(viewer, input, { kind: 'human', userId: viewer.userId })
  }

  /**
   * Création par une session (MCP) : à valider en portée équipe ou projet, prête en portée
   * personnelle. @throws MissionRuleError
   */
  async createBySession(
    viewer: Viewer,
    input: CreateMissionInput,
    session: SessionInput,
  ): Promise<MissionDetail> {
    return this.create(viewer, input, {
      kind: 'session',
      session: await this.sessionRef(viewer, session),
    })
  }

  /** « Modifier » une mission à valider ou prête. @throws MissionRuleError, MissionConflictError */
  async update(viewer: Viewer, slug: string, input: UpdateMissionInput): Promise<MissionDetail> {
    const current = await this.find(viewer, slug)
    if (current.updatedAt !== input.expectedUpdatedAt) {
      throw new MissionConflictError(slug, current.updatedAt)
    }
    const content: MissionContent = {
      title: input.title ?? current.title,
      summary: input.summary ?? current.summary,
      prompt: input.prompt ?? current.prompt,
      tags: input.tags ?? current.tags,
      originLabel: current.origin.label,
      team: current.scope.kind === 'team' ? current.scope.team : null,
      codeRef: current.codeRef,
    }
    const review = reviewMission(content, 'human')
    if (review.violations.length > 0) {
      throw new MissionRuleError(review.violations, review.missingSections)
    }
    const result = await this.store.update({
      viewer,
      slug,
      expectedUpdatedAt: input.expectedUpdatedAt,
      at: this.clock.now(),
      changes: {
        title: content.title.trim(),
        summary: content.summary.trim(),
        prompt: content.prompt,
        priority: input.priority ?? current.priority,
        tags: content.tags,
        batchId: input.batchId === undefined ? current.origin.batchId : input.batchId,
        suspicious: review.suspicious,
      },
    })
    const mission = updatedOrThrow(slug, result)
    if (result.kind === 'updated' && result.event !== null) {
      await this.journalWriter.write([journalEntry({ mission, event: result.event })])
    }
    return this.detail(viewer, mission)
  }

  // ── Actions humaines (UI) ──────────────────────────────────────────────────

  /** `expectedUpdatedAt` : mission affichée ; MissionConflictError si elle a changé depuis. */
  validate(viewer: Viewer, slug: string, expectedUpdatedAt?: string): Promise<MissionDetail> {
    return this.human(viewer, slug, { type: 'validate' }, expectedUpdatedAt)
  }

  /** Rejet d'une mission à valider : elle est supprimée ; renvoie l'événement. */
  async reject(viewer: Viewer, slug: string, reason: string | null): Promise<MissionEvent> {
    // Lue avant : une mission rejetée est supprimée, son rattachement avec elle.
    const current = await this.find(viewer, slug)
    const transition = await this.applyAs(
      viewer,
      slug,
      { type: 'reject', reason: reason === null ? null : redactReason(reason) },
      human(viewer),
    )
    if (transition.kind === 'deleted') {
      await this.journalWriter.write([
        { workspaceId: current.workspaceId, event: transition.event, mission: current },
      ])
    }
    return transition.event
  }

  /** Libération forcée par un humain : la mission redevient prête. */
  release(viewer: Viewer, slug: string, expectedUpdatedAt?: string): Promise<MissionDetail> {
    return this.human(viewer, slug, { type: 'release' }, expectedUpdatedAt)
  }

  drop(
    viewer: Viewer,
    slug: string,
    reason: string,
    expectedUpdatedAt?: string,
  ): Promise<MissionDetail> {
    return this.human(
      viewer,
      slug,
      { type: 'drop', reason: redactReason(reason) },
      expectedUpdatedAt,
    )
  }

  reopen(viewer: Viewer, slug: string): Promise<MissionDetail> {
    return this.human(viewer, slug, { type: 'reopen' })
  }

  // ── Maintenance ────────────────────────────────────────────────────────────

  /**
   * Tâche `missions` de la maintenance : libère les réservations échues et expire les missions non
   * prises arrivées à échéance, à l'heure de l'horloge du service.
   */
  async expireDue(): Promise<SweepCounts> {
    const { applied } = await this.store.expireDue(this.clock.now())
    await this.journalWriter.write(applied.map(journalEntry))
    const count = (type: MissionEvent['type']) =>
      applied.filter(({ event }) => event.type === type).length
    return { expired: count('expired'), released: count('released') }
  }

  // ── Sessions (MCP, plugin) ─────────────────────────────────────────────────

  /**
   * Prend une mission (par slug, ou la prochaine prête). `null` : file vide pour `next`.
   * @throws MissionNotFoundError, MissionTransitionError
   */
  async take(
    viewer: Viewer,
    target: TakeTarget,
    session: SessionInput,
  ): Promise<TakenMission | null> {
    const token = this.newToken()
    const result: TakeResult = await this.store.take({
      viewer,
      target,
      session: await this.sessionRef(viewer, session),
      tokenHash: hashReservationToken(token),
      at: this.clock.now(),
    })
    await this.journalWriter.write([
      ...result.swept.map(journalEntry),
      ...(result.kind === 'taken' ? [journalEntry(result)] : []),
    ])
    switch (result.kind) {
      case 'empty':
        return null
      case 'not-found':
        throw new MissionNotFoundError('slug' in target ? target.slug : 'next')
      case 'refused':
        throw new MissionTransitionError(result.error)
      case 'taken':
        return {
          mission: toMissionView(result.mission, await this.store.prerequisites(result.mission.id)),
          token,
          promptTokens: promptTokens(result.mission.prompt),
          linkedContexts: await this.linkedContexts(viewer, result.mission),
        }
    }
  }

  /** Contrôle de fraîcheur rapporté par la session (`git diff --name-only`). */
  freshness(
    viewer: Viewer,
    slug: string,
    holder: HolderInput,
    changedFiles: readonly string[],
  ): Promise<Mission> {
    return this.bySession(viewer, slug, holder, {
      type: 'freshness',
      changedFiles: cleanChangedFiles(changedFiles),
    })
  }

  complete(
    viewer: Viewer,
    slug: string,
    holder: HolderInput,
    result: MissionResult,
  ): Promise<Mission> {
    return this.bySession(viewer, slug, holder, {
      type: 'complete',
      result: redactMissionResult(result),
    })
  }

  dropBySession(
    viewer: Viewer,
    slug: string,
    holder: HolderInput,
    reason: string,
  ): Promise<Mission> {
    return this.bySession(viewer, slug, holder, { type: 'drop', reason: redactReason(reason) })
  }

  releaseBySession(viewer: Viewer, slug: string, holder: HolderInput): Promise<Mission> {
    return this.bySession(viewer, slug, holder, { type: 'release' })
  }

  /** Heartbeat (hook du plugin) : prolonge la réservation. Renvoie la nouvelle échéance. */
  async heartbeat(
    viewer: Viewer,
    slug: string,
    holder: HolderInput,
  ): Promise<{ expiresAt: string }> {
    const result: RenewResult = await this.store.renew({
      viewer,
      slug,
      session: await this.sessionRef(viewer, holder),
      tokenHash: hashReservationToken(holder.token),
      at: this.clock.now(),
    })
    switch (result.kind) {
      case 'renewed':
        return { expiresAt: result.mission.claim.expiresAt }
      case 'not-found':
        throw new MissionNotFoundError(slug)
      case 'refused':
        throw new MissionTransitionError(result.error)
      case 'token-mismatch':
        throw new MissionReservationError(slug)
    }
  }

  // ── Interne ────────────────────────────────────────────────────────────────

  private async create(
    viewer: Viewer,
    input: CreateMissionInput,
    creator: CreatorActor,
  ): Promise<MissionDetail> {
    const review = reviewMission(
      {
        title: input.title,
        summary: input.summary,
        prompt: input.prompt,
        tags: input.tags,
        originLabel: input.origin.label,
        team: input.scope.kind === 'team' ? input.scope.team : null,
        codeRef: input.codeRef,
      },
      creator.kind,
    )
    if (review.violations.length > 0) {
      throw new MissionRuleError(review.violations, review.missingSections)
    }
    const scope = scopeOf(viewer, input.scope)
    // Accès repo GitHub (PR 9) : le repo du code et celui de la portée doivent être accessibles.
    const repos = scope.kind === 'project' ? [input.codeRef.repo, scope.repo] : [input.codeRef.repo]
    if (!repos.every((repo) => canUseRepo(viewer.repoAccess, repo))) {
      throw new MissionRuleError(['repo-forbidden'])
    }
    const workspace = input.workspace ?? null
    // Avant toute résolution : une mission personnelle ne se montre pas aux membres d'un workspace.
    const linkViolations = reviewWorkspaceLink(scope.kind, workspace)
    if (linkViolations.length > 0) throw new MissionRuleError(linkViolations)
    const dependencies = {
      dependsOn: input.dependsOn ?? [],
      batchId: input.origin.batchId,
      scope,
    }
    let prerequisites = reviewedPrerequisites(
      dependencies,
      await this.store.dependencies(viewer, dependencies.dependsOn),
    )
    const linkedContextIds = await this.checkLinkedContexts(viewer, input.linkedContextIds)
    const workspaceId = await this.workspaceIdOf(viewer, workspace)
    const base = slugify(input.title).slice(0, SLUG_MAX_LENGTH).replace(/-+$/, '') || 'mission'
    let attempt = 1
    let rereads = 0
    while (attempt <= SLUG_ATTEMPTS) {
      const { mission, event } = createMission(
        {
          id: this.newId(),
          slug: slugCandidate(base, attempt),
          title: input.title.trim(),
          summary: input.summary.trim(),
          prompt: input.prompt,
          priority: input.priority,
          tags: input.tags,
          scope,
          origin: {
            label: input.origin.label.trim(),
            batchId: input.origin.batchId,
            session: creator.kind === 'session' ? creator.session : null,
            createdBy: viewer.userId,
          },
          codeRef: { ...input.codeRef, files: review.files },
          freshness: null,
          linkedContextIds,
          workspaceId,
          suspicious: review.suspicious,
        },
        creator,
        this.clock.now(),
      )
      const result = await this.store.create(mission, event, prerequisites)
      switch (result.kind) {
        case 'created':
          await this.journalWriter.write([journalEntry({ mission, event })])
          return this.detail(viewer, mission)
        case 'slug-taken':
          attempt += 1
          break
        case 'prerequisites-changed':
          // Un prérequis a changé depuis la revue : revu à nouveau sur les faits relus sous verrou
          // (fermé ou disparu → MissionRuleError), puis nouvel essai.
          if (rereads === PREREQUISITE_REREADS) {
            throw new MissionPrerequisitesUnstableError(rereads)
          }
          rereads += 1
          prerequisites = reviewedPrerequisites(dependencies, result.found)
      }
    }
    throw new MissionRuleError(['slug-taken'])
  }

  /** @throws WorkspaceNotFoundError, WorkspaceForbiddenError, WorkspaceClosedError */
  private async workspaceIdOf(viewer: Viewer, slug: string | null): Promise<string | null> {
    if (slug === null) return null
    return (await this.journal.resolve(viewer, slug)).id
  }

  private async find(viewer: Viewer, slug: string): Promise<Mission> {
    const mission = await this.store.findBySlug(viewer, slug)
    if (mission === null) throw new MissionNotFoundError(slug)
    return mission
  }

  private async detail(viewer: Viewer, mission: Mission): Promise<MissionDetail> {
    const [linkedContexts, events, prerequisites] = await Promise.all([
      this.linkedContexts(viewer, mission),
      this.store.events(mission.id),
      this.store.prerequisites(mission.id),
    ])
    const userNames = await this.store.userNames(missionUserIds(mission, events))
    return {
      mission: toMissionView(mission, prerequisites),
      promptTokens: promptTokens(mission.prompt),
      linkedContexts,
      events,
      userNames,
    }
  }

  private async human(
    viewer: Viewer,
    slug: string,
    command: ApplyCommand,
    expectedUpdatedAt?: string,
  ): Promise<MissionDetail> {
    const transition = await this.applyAs(viewer, slug, command, human(viewer), {
      expectedUpdatedAt,
    })
    if (transition.kind === 'deleted') throw new MissionNotFoundError(slug)
    return this.detail(viewer, transition.mission)
  }

  private async bySession(
    viewer: Viewer,
    slug: string,
    holder: HolderInput,
    command: ApplyCommand,
  ): Promise<Mission> {
    const session = await this.sessionRef(viewer, holder)
    const transition = await this.applyAs(
      viewer,
      slug,
      command,
      { kind: 'session', session },
      { tokenHash: hashReservationToken(holder.token) },
    )
    if (transition.kind === 'deleted') throw new MissionNotFoundError(slug)
    return transition.mission
  }

  private async applyAs(
    viewer: Viewer,
    slug: string,
    command: ApplyCommand,
    actor: HumanOrSession,
    guard: { readonly tokenHash?: string; readonly expectedUpdatedAt?: string | undefined } = {},
  ): Promise<Transition> {
    const result: ApplyResult = await this.store.apply({
      viewer,
      slug,
      command,
      actor,
      tokenHash: guard.tokenHash ?? null,
      ...(guard.expectedUpdatedAt === undefined
        ? {}
        : { expectedUpdatedAt: guard.expectedUpdatedAt }),
      at: this.clock.now(),
    })
    switch (result.kind) {
      case 'applied':
        await this.journalWriter.write([
          ...(result.transition.kind === 'updated' ? [journalEntry(result.transition)] : []),
          ...result.unblocked.map(journalEntry),
        ])
        return result.transition
      case 'not-found':
        throw new MissionNotFoundError(slug)
      case 'refused':
        throw new MissionTransitionError(result.error)
      case 'token-mismatch':
        throw new MissionReservationError(slug)
      case 'conflict':
        throw new MissionConflictError(slug, result.updatedAt)
    }
  }

  private async sessionRef(viewer: Viewer, input: SessionInput): Promise<SessionRef> {
    return {
      userId: viewer.userId,
      userName: (await this.store.userName(viewer.userId)) ?? viewer.userId,
      sessionLabel: input.session,
      repo: input.repo,
    }
  }

  /** Contextes liés publiés et visibles, sans doublon. @throws MissionRuleError */
  private async checkLinkedContexts(viewer: Viewer, ids: readonly string[]): Promise<ContextId[]> {
    const checked = await checkLinkedContexts(this.contextStore, viewer, ids)
    if (checked === null) throw new MissionRuleError(['unknown-context'])
    return checked
  }

  private linkedContexts(
    viewer: Viewer,
    mission: Pick<Mission, 'linkedContextIds'>,
  ): Promise<MissionLinkedContext[]> {
    return resolveLinkedContexts(this.contextStore, viewer, mission.linkedContextIds)
  }
}

/** Transition appliquée, à journaliser dans le workspace de sa mission (s'il y en a un). */
function journalEntry(transition: Pick<JobTransition, 'mission' | 'event'>): JournalTransition {
  return {
    workspaceId: transition.mission.workspaceId,
    event: transition.event,
    mission: transition.mission,
  }
}

function human(viewer: Viewer): { readonly kind: 'human'; readonly userId: string } {
  return { kind: 'human', userId: viewer.userId }
}

/** Une portée personnelle est toujours celle de son auteur. */
function scopeOf(viewer: Viewer, input: MissionScopeInput): Scope {
  switch (input.kind) {
    case 'personal':
      return { kind: 'personal', owner: viewer.userId }
    case 'team':
      return { kind: 'team', team: input.team }
    case 'project':
      return { kind: 'project', repo: input.repo }
  }
}

/** Dépendances demandées à la création, et ce que le domaine doit savoir de la mission créée. */
interface DependencyRequest {
  readonly dependsOn: readonly string[]
  readonly batchId: string | null
  readonly scope: Scope
}

/**
 * Prérequis trouvés, revus par le domaine (`reviewDependencies`), dans l'ordre demandé.
 * @throws MissionRuleError
 */
function reviewedPrerequisites(
  request: DependencyRequest,
  found: readonly FoundPrerequisite[],
): FoundPrerequisite[] {
  const violations = reviewDependencies(request.dependsOn, request.batchId, request.scope, found)
  if (violations.length > 0) throw new MissionRuleError(violations)
  const bySlug = new Map(found.map((prerequisite) => [prerequisite.slug, prerequisite]))
  return request.dependsOn.flatMap((slug) => bySlug.get(slug) ?? [])
}

function updatedOrThrow(slug: string, result: UpdateResult): Mission {
  switch (result.kind) {
    case 'updated':
      return result.mission
    case 'not-found':
      throw new MissionNotFoundError(slug)
    case 'conflict':
      throw new MissionConflictError(slug, result.updatedAt)
    case 'not-editable':
      throw new MissionTransitionError({
        rejection: 'invalid-status',
        status: result.status,
        command: 'edit',
      })
    case 'rejected':
      throw new MissionRuleError(result.violations)
  }
}
