import { slugify } from '@mnemo/domain/context/slug.ts'
import { DEMO_USERS } from '@mnemo/domain/fixtures/workspaces.ts'
import { toContextId, type Scope } from '@mnemo/domain/context/types.ts'
import {
  MissionBatchNotFoundError,
  MissionConflictError,
  MissionNotFoundError,
  MissionReservationError,
  MissionRuleError,
  MissionTransitionError,
} from '@mnemo/domain/missions/errors.ts'
import { countStatuses, toFilterCounts } from '@mnemo/domain/missions/counts.ts'
import {
  pendingPrerequisites,
  reviewBatchChange,
  reviewDependencies,
} from '@mnemo/domain/missions/dependencies.ts'
import {
  applyEdit,
  createMission,
  transition,
  type MissionCommand,
} from '@mnemo/domain/missions/lifecycle.ts'
import { redactReason, reviewMission, reviewWorkspaceLink } from '@mnemo/domain/missions/review.ts'
import {
  MISSION_FILTER_STATUSES,
  toMissionSummary,
  type MissionBatchFacet,
  type Mission,
  type MissionBatch,
  type MissionDetail,
  type MissionLinkedContext,
  type MissionList,
  missionUserIds,
  promptTokens,
  compareBatchEntry,
  toMissionBatchFacets,
  toMissionFacets,
  type MissionActor,
  type MissionEvent,
  type MissionEventActor,
  type MissionView,
} from '@mnemo/domain/missions/types.ts'
import { canPurgeBatch } from '@mnemo/domain/missions/purge.ts'
import { toMissionView } from '@mnemo/domain/missions/view.ts'
import type { SessionRef } from '@mnemo/domain/sessions/session.ts'
import {
  WorkspaceClosedError,
  WorkspaceForbiddenError,
  WorkspaceNotFoundError,
} from '@mnemo/domain/shared/errors.ts'

import type { Clock } from '../../application/ports/Clock.ts'
import type {
  CreateMissionCommand,
  MissionListQuery,
  MissionRepository,
  MissionScopeInput,
  UpdateMissionCommand,
} from '../../application/ports/MissionRepository.ts'
import { visibleState, type InMemoryState, type MissionRecord } from './InMemoryStore.ts'
import { dependentsOf, foundDependencies, prerequisitesOf } from './missionGraph.ts'
import { recordInJournal } from './missionJournal.ts'
import {
  simulateMutation,
  simulatePrimary,
  simulateSecondary,
  type SimulationOptions,
} from './simulation.ts'

function isSessionActor(actor: MissionEventActor): actor is SessionRef {
  return 'sessionLabel' in actor
}

/**
 * Noms des utilisateurs cités, comme le serveur : utilisateurs de la démo, puis noms portés par les
 * sessions du détail. Un identifiant inconnu reste absent.
 */
function userNamesOf(mission: Mission, events: readonly MissionEvent[]): Record<string, string> {
  const known = new Map<string, string>(Object.values(DEMO_USERS).map(({ id, name }) => [id, name]))
  const actors: (MissionEventActor | null | undefined)[] = [
    mission.origin.session,
    mission.claim?.session,
    mission.freshness?.checkedBy,
    ...events.map((event) => event.actor),
  ]
  for (const actor of actors) {
    if (actor !== null && actor !== undefined && isSessionActor(actor)) {
      known.set(actor.userId, actor.userName)
    }
  }
  return Object.fromEntries(
    missionUserIds(mission, events).flatMap((id) => {
      const name = known.get(id)
      return name === undefined ? [] : [[id, name]]
    }),
  )
}

/** Utilisateur de la démo (les actions humaines de l'UI lui sont attribuées). */
const CURRENT_USER_ID = 'brice'
const HUMAN = { kind: 'human', userId: CURRENT_USER_ID } as const
/** Le job de maintenance : auteur du déblocage d'une mission en attente. */
const JOB = { kind: 'job' } as const

/** File par priorité, puis ancienneté (comme le serveur). */
function byQueueOrder(a: MissionRecord, b: MissionRecord): number {
  return (
    a.mission.priority.localeCompare(b.mission.priority) ||
    a.mission.createdAt.localeCompare(b.mission.createdAt) ||
    a.mission.id.localeCompare(b.mission.id)
  )
}

function scopeOf(input: MissionScopeInput): Scope {
  switch (input.kind) {
    case 'personal':
      return { kind: 'personal', owner: CURRENT_USER_ID }
    case 'team':
      return { kind: 'team', team: input.team }
    case 'project':
      return { kind: 'project', repo: input.repo }
  }
}

/**
 * Joue le rôle du serveur : mêmes règles du domaine (relecture, prérequis, cycle de vie, garde de
 * version, journal du workspace rattaché). `takeAsSession` et `completeAsSession`, hors du port de
 * l'UI, jouent une session Claude Code (plugin) pour la suite de contrat.
 */
export class InMemoryMissionRepository implements MissionRepository {
  private sequence = 0
  /** Jeton de réservation remis à la session qui tient chaque mission (par identifiant). */
  private readonly claimTokens = new Map<string, string>()

  constructor(
    private readonly state: InMemoryState,
    private readonly simulation: SimulationOptions,
    private readonly clock: Clock,
  ) {}

  list(query: MissionListQuery): Promise<MissionList> {
    return simulatePrimary(this.simulation, () => {
      const inBatch = this.visible().filter(
        ({ mission }) => query.batchId === null || mission.origin.batchId === query.batchId,
      )
      const inTab = ({ mission }: { readonly mission: Mission }) =>
        MISSION_FILTER_STATUSES[query.filter].includes(mission.status)
      const inTabAndBatch = inBatch.filter(inTab)
      const matching = inBatch.filter(
        ({ mission }) =>
          query.tags.every((tag) => mission.tags.includes(tag)) &&
          (query.repo === null || mission.codeRef.repo === query.repo),
      )
      return {
        items: matching
          .filter(inTab)
          .sort(byQueueOrder)
          .map((record) => toMissionSummary(this.view(record))),
        counts: toFilterCounts(countStatuses(matching.map(({ mission }) => mission))),
        facets: toMissionFacets(
          inTabAndBatch.flatMap(({ mission }) => mission.tags),
          inTabAndBatch.map(({ mission }) => mission.codeRef.repo),
          this.batchFacets(this.visible().filter(inTab)),
        ),
      }
    })
  }

  /**
   * Lots des missions de l'onglet (membres, ordre, borne). Libellé : première mission visible du lot,
   * tous statuts, stable d'un onglet à l'autre (comme `batch` et le serveur).
   */
  private batchFacets(inTab: readonly MissionRecord[]): readonly MissionBatchFacet[] {
    const everyone = this.visible().map(({ mission }) => mission)
    return toMissionBatchFacets(inTab.map(({ mission }) => mission)).map(({ batchId }) => {
      const first = everyone
        .filter((mission) => mission.origin.batchId === batchId)
        .sort(compareBatchEntry)[0]
      return { batchId, label: first?.origin.label ?? batchId }
    })
  }

  batch(batchId: string): Promise<MissionBatch> {
    return simulateSecondary(this.simulation, () => {
      const records = this.visible().filter(({ mission }) => mission.origin.batchId === batchId)
      // Même première mission que la facette Lot (et que le serveur) : entrée dans le lot, puis `id`.
      const first = [...records].sort((a, b) => compareBatchEntry(a.mission, b.mission))[0]
      if (first === undefined) throw new MissionBatchNotFoundError(batchId)
      const { mission } = first
      return {
        batchId,
        label: mission.origin.label,
        session: mission.origin.session,
        repo: mission.codeRef.repo,
        commit: mission.codeRef.commit,
        createdAt: mission.createdAt,
        counts: countStatuses(records.map(({ mission }) => mission)),
        total: records.length,
      }
    })
  }

  get(slug: string): Promise<MissionDetail> {
    return simulatePrimary(this.simulation, () => this.detail(this.find(slug)))
  }

  create(command: CreateMissionCommand): Promise<MissionDetail> {
    return simulateMutation(this.simulation, () => {
      const review = reviewMission(
        {
          title: command.title,
          summary: command.summary,
          prompt: command.prompt,
          tags: command.tags,
          originLabel: command.origin.label,
          team: command.scope.kind === 'team' ? command.scope.team : null,
          codeRef: command.codeRef,
        },
        'human',
      )
      if (review.violations.length > 0) {
        throw new MissionRuleError(review.violations, review.missingSections)
      }
      const scope = scopeOf(command.scope)
      // Comme le serveur : avant toute résolution, une mission personnelle ne se rattache pas.
      const linkViolations = reviewWorkspaceLink(scope.kind, command.workspace)
      if (linkViolations.length > 0) throw new MissionRuleError(linkViolations)
      const found = foundDependencies(this.visible(), command.dependsOn)
      const dependencyViolations = reviewDependencies(
        command.dependsOn,
        command.origin.batchId,
        scope,
        found,
      )
      if (dependencyViolations.length > 0) throw new MissionRuleError(dependencyViolations)
      if (!command.linkedContextIds.every((id) => this.isLinkable(id))) {
        throw new MissionRuleError(['unknown-context'])
      }
      const workspaceId = this.attachableWorkspace(command.workspace)
      this.sequence += 1
      const { mission, event } = createMission(
        {
          id: `mission-ui-${String(this.sequence)}`,
          slug: this.freeSlug(command.title),
          title: command.title.trim(),
          summary: command.summary.trim(),
          prompt: command.prompt,
          priority: command.priority,
          tags: command.tags,
          scope,
          origin: { ...command.origin, session: null, createdBy: CURRENT_USER_ID },
          codeRef: { ...command.codeRef, files: review.files },
          freshness: null,
          linkedContextIds: command.linkedContextIds.map(toContextId),
          workspaceId,
          suspicious: review.suspicious,
        },
        HUMAN,
        this.clock.now(),
      )
      const record = {
        mission,
        events: [event],
        dependsOn: command.dependsOn.flatMap(
          (slug) =>
            this.state.missions.find((item) => item.mission.slug === slug)?.mission.id ?? [],
        ),
      }
      this.state.missions.push(record)
      recordInJournal(this.state, mission, event, this.clock.now())
      return this.detail(record)
    })
  }

  update(slug: string, command: UpdateMissionCommand): Promise<MissionDetail> {
    return simulateMutation(this.simulation, () => {
      const record = this.find(slug)
      const { mission } = record
      if (mission.updatedAt !== command.expectedUpdatedAt) {
        throw new MissionConflictError(slug, mission.updatedAt)
      }
      if (mission.status !== 'draft' && mission.status !== 'ready') {
        throw new MissionTransitionError({
          rejection: 'invalid-status',
          status: mission.status,
          command: 'edit',
        })
      }
      const review = reviewMission(
        {
          title: command.title,
          summary: command.summary,
          prompt: command.prompt,
          tags: command.tags,
          originLabel: mission.origin.label,
          team: mission.scope.kind === 'team' ? mission.scope.team : null,
          codeRef: mission.codeRef,
        },
        'human',
      )
      if (review.violations.length > 0) {
        throw new MissionRuleError(review.violations, review.missingSections)
      }
      const changes = {
        title: command.title.trim(),
        summary: command.summary.trim(),
        prompt: command.prompt,
        priority: command.priority,
        tags: command.tags,
        batchId: command.batchId,
      }
      const violations = reviewBatchChange(
        mission.origin.batchId,
        command.batchId,
        record.dependsOn.length + dependentsOf(this.state, mission.id).length,
      )
      if (violations.length > 0) throw new MissionRuleError(violations)
      // Comme le serveur : une mission prête validée repasse à valider ; rien de changé, rien d'écrit.
      const edited = applyEdit(mission, changes, CURRENT_USER_ID, this.clock.now())
      if (edited === null) return this.detail(record)
      record.mission = { ...edited.mission, suspicious: review.suspicious }
      record.events = [...record.events, edited.event]
      recordInJournal(this.state, record.mission, edited.event, this.clock.now())
      return this.detail(record)
    })
  }

  validate(slug: string, expectedUpdatedAt?: string): Promise<MissionDetail> {
    return this.act(slug, { type: 'validate' }, expectedUpdatedAt)
  }

  async reject(slug: string, reason: string | null): Promise<void> {
    await simulateMutation(this.simulation, () => {
      const record = this.find(slug)
      this.apply(record, {
        type: 'reject',
        reason: reason === null ? null : redactReason(reason),
        dependents: dependentsOf(this.state, record.mission.id).length,
      })
    })
  }

  async purgeBatch(batchId: string): Promise<number> {
    return simulateMutation(this.simulation, () => {
      const records = this.visible().filter(({ mission }) => mission.origin.batchId === batchId)
      const verdict = canPurgeBatch(records.map(({ mission }) => mission))
      if (verdict.ok) {
        // Comme le serveur : l'historique reste (le journal d'un workspace n'en dit rien).
        const purged = new Set(records)
        this.state.missions = this.state.missions.filter((record) => !purged.has(record))
        return purged.size
      }
      if (verdict.reason === 'batch-empty') throw new MissionBatchNotFoundError(batchId)
      throw new MissionTransitionError({
        rejection: 'batch-not-closed',
        status: verdict.status,
        command: 'purge',
      })
    })
  }

  release(slug: string, expectedUpdatedAt?: string): Promise<MissionDetail> {
    return this.act(slug, { type: 'release' }, expectedUpdatedAt)
  }

  drop(slug: string, reason: string, expectedUpdatedAt?: string): Promise<MissionDetail> {
    return this.act(slug, { type: 'drop', reason: redactReason(reason) }, expectedUpdatedAt)
  }

  reopen(slug: string): Promise<MissionDetail> {
    return this.act(slug, { type: 'reopen' })
  }

  /**
   * Prise par une session (plugin, `POST /api/missions/take` par slug) : refusée tant qu'un prérequis
   * n'est pas terminé. Renvoie le jeton de réservation.
   */
  takeAsSession(slug: string, sessionLabel: string): Promise<string> {
    return simulateMutation(this.simulation, () => {
      const record = this.find(slug)
      const pending = pendingPrerequisites(prerequisitesOf(this.state, record)).length
      const session: SessionRef = {
        userId: CURRENT_USER_ID,
        userName: DEMO_USERS.brice.name,
        sessionLabel,
        repo: record.mission.codeRef.repo,
      }
      this.apply(
        record,
        { type: 'take', pendingPrerequisites: pending },
        { kind: 'session', session },
      )
      this.sequence += 1
      const token = `chmr_memoire_${String(this.sequence)}`
      this.claimTokens.set(record.mission.id, token)
      return token
    })
  }

  /**
   * Fin d'une mission par la session qui la tient (`mission_complete`) ; le dernier prérequis
   * terminé débloque ses dépendantes en attente, dans la même opération (comme le serveur).
   */
  completeAsSession(slug: string, token: string, summary: string): Promise<void> {
    return simulateMutation(this.simulation, () => {
      const record = this.find(slug)
      const { mission } = record
      if (mission.status !== 'in_progress' || this.claimTokens.get(mission.id) !== token) {
        throw new MissionReservationError(slug)
      }
      const result = { summary, deliverables: [], metrics: [], acceptanceMet: true }
      this.apply(
        record,
        { type: 'complete', result },
        { kind: 'session', session: mission.claim.session },
      )
      this.claimTokens.delete(mission.id)
      for (const dependent of dependentsOf(this.state, mission.id)) {
        const pending = pendingPrerequisites(prerequisitesOf(this.state, dependent)).length
        if (dependent.mission.status === 'ready' && pending === 0) {
          this.apply(dependent, { type: 'unblock', pendingPrerequisites: 0 }, JOB)
        }
      }
    })
  }

  private act(
    slug: string,
    command: MissionCommand,
    expectedUpdatedAt?: string,
  ): Promise<MissionDetail> {
    return simulateMutation(this.simulation, () => {
      const record = this.find(slug)
      // Comme le serveur : garde facultative contre une mission modifiée depuis son affichage.
      if (expectedUpdatedAt !== undefined && record.mission.updatedAt !== expectedUpdatedAt) {
        throw new MissionConflictError(slug, record.mission.updatedAt)
      }
      this.apply(record, command)
      return this.detail(record)
    })
  }

  /**
   * Transition du domaine (par défaut au nom de l'utilisateur de la démo), journalisée dans le
   * workspace rattaché ; un rejet supprime la mission.
   */
  private apply(record: MissionRecord, command: MissionCommand, actor: MissionActor = HUMAN): void {
    const now = this.clock.now()
    const result = transition(record.mission, command, actor, now)
    if (!result.ok) throw new MissionTransitionError(result.error)
    const { value } = result
    if (value.kind === 'deleted') {
      this.state.missions = this.state.missions.filter((item) => item !== record)
      recordInJournal(this.state, record.mission, value.event, now)
      return
    }
    record.mission = value.mission
    record.events = [...record.events, value.event]
    recordInJournal(this.state, value.mission, value.event, now)
  }

  /** Comme le serveur (`resolveForMission`) : workspace existant, dont Brice est membre, ouvert. */
  private attachableWorkspace(slug: string | null): string | null {
    if (slug === null) return null
    const record = this.state.workspaces.find(({ workspace }) => workspace.slug === slug)
    if (record === undefined) throw new WorkspaceNotFoundError(slug)
    if (!record.members.some((member) => member.userId === CURRENT_USER_ID)) {
      throw new WorkspaceForbiddenError(slug)
    }
    if (record.workspace.status === 'closed') throw new WorkspaceClosedError(slug)
    return record.workspace.id
  }

  /** Mission servie avec ses faits dérivés (prérequis, attente, approbation). */
  private view(record: MissionRecord): MissionView {
    return toMissionView(record.mission, prerequisitesOf(this.state, record))
  }

  /** Missions visibles : `empty` et `missions-empty` présentent une file vide (maquette 32). */
  private visible(): MissionRecord[] {
    const mode = this.simulation.mode()
    if (mode === 'missions-empty') return []
    return visibleState(this.state, mode).missions.filter(
      ({ mission }) => mission.scope.kind !== 'personal' || mission.scope.owner === CURRENT_USER_ID,
    )
  }

  private find(slug: string): MissionRecord {
    const record = this.visible().find(({ mission }) => mission.slug === slug)
    if (record === undefined) throw new MissionNotFoundError(slug)
    return record
  }

  private freeSlug(title: string): string {
    const base = slugify(title).slice(0, 60).replace(/-+$/, '') || 'mission'
    const taken = new Set(this.state.missions.map(({ mission }) => mission.slug))
    let attempt = 1
    let slug = base
    while (taken.has(slug)) {
      attempt += 1
      slug = `${base}-${String(attempt)}`
    }
    return slug
  }

  /** Comme le serveur (`checkLinkedContexts`) : contexte publié et visible de l'utilisateur. */
  private isLinkable(id: string): boolean {
    const context = this.state.contexts.find((record) => record.context.id === id)?.context
    if (context?.status !== 'published' || context.publishedVersion === null) return false
    return context.scope.kind !== 'personal' || context.scope.owner === CURRENT_USER_ID
  }

  private detail(record: MissionRecord): MissionDetail {
    const { mission } = record
    return {
      mission: this.view(record),
      promptTokens: promptTokens(mission.prompt),
      linkedContexts: this.linkedContexts(mission),
      events: record.events,
      userNames: userNamesOf(mission, record.events),
    }
  }

  private linkedContexts(mission: Mission): MissionLinkedContext[] {
    return mission.linkedContextIds.flatMap((id) => {
      const found = this.state.contexts.find(({ context }) => context.id === id)
      const published = found?.context.publishedVersion
      if (found === undefined || published === null || published === undefined) return []
      return [
        { id, slug: found.context.slug, title: found.context.title, version: published.number },
      ]
    })
  }
}
