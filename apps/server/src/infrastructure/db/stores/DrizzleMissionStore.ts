/**
 * Missions sur Postgres (Drizzle). Toute écriture lit la mission visée sous verrou de ligne
 * (`SELECT … FOR UPDATE`) : deux connexions ne peuvent donc pas lire la même mission `ready` puis la
 * prendre chacune ; la seconde attend, puis relit la mission déjà `in_progress` et la `transition` du
 * domaine la refuse. `next` et le balayage des échéances sautent les lignes déjà verrouillées
 * (`SKIP LOCKED`) : une mission prise ou expirée par une transaction concurrente n'est pas retraitée.
 * Prérequis (faits lus sous verrou, ordre des verrous) : `missionDependencies.ts`.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { z } from 'zod'

import { toContextId } from '@mnemo/domain/context/types.ts'
import { emptyStatusCounts } from '@mnemo/domain/missions/counts.ts'
import {
  livePrerequisites,
  pendingPrerequisites,
  type MissionPrerequisite,
  reviewBatchChange,
} from '@mnemo/domain/missions/dependencies.ts'
import {
  applyEdit,
  renewClaim,
  transition,
  type MissionCommand,
  type Transition,
} from '@mnemo/domain/missions/lifecycle.ts'
import {
  MISSION_BATCH_FACET_LIMIT,
  MISSION_FILTER_STATUSES,
  missionFromFields,
  toMissionFacets,
  toMissionSummary,
  type DraftMission,
  type Mission,
  type MissionActor,
  type Freshness,
  type MissionClaim,
  type MissionCore,
  type MissionEvent,
  type MissionEventActor,
  type MissionBatchFacet,
  type MissionFacets,
  type MissionStatus,
  type MissionStatusCounts,
  type MissionStatusFields,
  type MissionSummary,
  type ReadyMission,
  type Validation,
} from '@mnemo/domain/missions/types.ts'
import { canPurgeBatch, purgedEvent } from '@mnemo/domain/missions/purge.ts'
import { toMissionView } from '@mnemo/domain/missions/view.ts'
import { MissionResultSchema } from '@mnemo/domain/schemas/missions.ts'
import { isSameSession, type SessionRef } from '@mnemo/domain/sessions/session.ts'

import type {
  ApplyCommand,
  ApplyResult,
  ApplyWrite,
  CreateResult,
  FoundPrerequisite,
  JobTransition,
  MissionBatchOrigin,
  MissionQuery,
  MissionRows,
  MissionStore,
  RenewResult,
  RenewWrite,
  NextFilters,
  PurgeBatchResult,
  PurgeBatchWrite,
  SweepResult,
  TakeOutcome,
  TakeResult,
  TakeWrite,
  UpdateResult,
  UpdateWrite,
} from '../../../application/ports/MissionStore.ts'
import type { Viewer } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { missionDependencies, missionEvents, missions, missionTags, users } from '../schema.ts'
import {
  dependenciesIn,
  dependentCountOf,
  humanApproved,
  insertDependencies,
  lockFound,
  lockPrerequisitesOf,
  lockPrerequisitesOfSlug,
  lockReadyDependents,
  noLivePrerequisite,
  noPendingPrerequisite,
  prerequisiteFactsOf,
  prerequisiteIdsIn,
  prerequisitesIn,
  tryLockPrerequisites,
  unblockedSince,
  type PrerequisiteFact,
  missionVisibleTo as visibleTo,
} from './missionDependencies.ts'
import { appendEvent, insertTags, lifecycleColumns, missionRow } from './missionRecords.ts'
import { scopeOf } from './scopeRecords.ts'
import { userNameIn, userNamesIn } from './userRecords.ts'

type MissionRow = typeof missions.$inferSelect
type EventRow = typeof missionEvents.$inferSelect

/**
 * Colonnes de la file : tout sauf le prompt (jusqu'à 8 000 caractères, jamais affiché dans la liste)
 * et l'empreinte du jeton de réservation.
 */
const SUMMARY_COLUMNS = {
  id: missions.id,
  slug: missions.slug,
  title: missions.title,
  summary: missions.summary,
  priority: missions.priority,
  status: missions.status,
  scopeKind: missions.scopeKind,
  scopeValue: missions.scopeValue,
  originLabel: missions.originLabel,
  originBatchId: missions.originBatchId,
  originUserId: missions.originUserId,
  originSessionLabel: missions.originSessionLabel,
  originRepo: missions.originRepo,
  createdBy: missions.createdBy,
  codeRefRepo: missions.codeRefRepo,
  codeRefCommit: missions.codeRefCommit,
  codeRefFiles: missions.codeRefFiles,
  freshnessCheckedAt: missions.freshnessCheckedAt,
  freshnessChangedFiles: missions.freshnessChangedFiles,
  freshnessUserId: missions.freshnessUserId,
  freshnessSessionLabel: missions.freshnessSessionLabel,
  freshnessRepo: missions.freshnessRepo,
  linkedContextIds: missions.linkedContextIds,
  workspaceId: missions.workspaceId,
  suspicious: missions.suspicious,
  validationBy: missions.validationBy,
  validationAt: missions.validationAt,
  claimUserId: missions.claimUserId,
  claimSessionLabel: missions.claimSessionLabel,
  claimRepo: missions.claimRepo,
  claimAcquiredAt: missions.claimAcquiredAt,
  claimExpiresAt: missions.claimExpiresAt,
  result: missions.result,
  dropReason: missions.dropReason,
  createdAt: missions.createdAt,
  batchedAt: missions.batchedAt,
  expiresAt: missions.expiresAt,
  closedAt: missions.closedAt,
  updatedAt: missions.updatedAt,
}
type SummaryRow = Omit<MissionRow, 'prompt' | 'claimTokenHash'>
type Names = ReadonlyMap<string, string>

const JOB: MissionActor = { kind: 'job' }
const StringListSchema = z.array(z.string())

// ── Lecture : ligne → domaine ────────────────────────────────────────────────

function parseJson<T>(text: string, schema: z.ZodType<T>): T {
  const value: unknown = JSON.parse(text)
  return schema.parse(value)
}

/** Colonne obligatoire pour ce statut : son absence est une incohérence de la base. */
function required<T>(value: T | null, column: string, row: SummaryRow): T {
  if (value === null) throw new Error(`Mission ${row.id} incohérente : ${column} manquant`)
  return value
}

function sessionOf(
  names: Names,
  userId: string | null,
  sessionLabel: string | null,
  repo: string | null,
): SessionRef | null {
  if (userId === null || sessionLabel === null) return null
  return { userId, userName: names.get(userId) ?? userId, sessionLabel, repo }
}

function claimOf(row: SummaryRow, names: Names): MissionClaim {
  const userId = required(row.claimUserId, 'claim_user_id', row)
  return {
    session: {
      userId,
      userName: names.get(userId) ?? userId,
      sessionLabel: required(row.claimSessionLabel, 'claim_session_label', row),
      repo: row.claimRepo,
    },
    acquiredAt: required(row.claimAcquiredAt, 'claim_acquired_at', row),
    expiresAt: required(row.claimExpiresAt, 'claim_expires_at', row),
  }
}

/** Fraîcheur : absente si jamais rapportée ; une ligne à moitié remplie est une incohérence. */
function freshnessOf(row: SummaryRow, names: Names): Freshness | null {
  if (row.freshnessCheckedAt === null) return null
  const userId = required(row.freshnessUserId, 'freshness_user_id', row)
  return {
    checkedAt: row.freshnessCheckedAt,
    changedFiles: parseJson(
      required(row.freshnessChangedFiles, 'freshness_changed_files', row),
      StringListSchema,
    ),
    checkedBy: {
      userId,
      userName: names.get(userId) ?? userId,
      sessionLabel: required(row.freshnessSessionLabel, 'freshness_session_label', row),
      repo: row.freshnessRepo,
    },
  }
}

/** Validation : absente tant qu'aucun humain n'a validé ; à moitié remplie, une incohérence. */
function validationOf(row: SummaryRow): Validation | null {
  if (row.validationBy === null) return null
  return { by: row.validationBy, at: required(row.validationAt, 'validation_at', row) }
}

function summaryCoreOf(
  row: SummaryRow,
  tags: readonly string[],
  names: Names,
): Omit<MissionCore, 'prompt'> {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    priority: row.priority,
    tags,
    scope: scopeOf(row.scopeKind, row.scopeValue),
    origin: {
      label: row.originLabel,
      batchId: row.originBatchId,
      session: sessionOf(names, row.originUserId, row.originSessionLabel, row.originRepo),
      createdBy: row.createdBy,
    },
    codeRef: {
      repo: row.codeRefRepo,
      commit: row.codeRefCommit,
      files: parseJson(row.codeRefFiles, StringListSchema),
    },
    freshness: freshnessOf(row, names),
    linkedContextIds: parseJson(row.linkedContextIds, StringListSchema).map(toContextId),
    workspaceId: row.workspaceId,
    suspicious: row.suspicious,
    createdAt: row.createdAt,
    batchedAt: row.batchedAt,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  }
}

function statusFieldsOf(row: SummaryRow, names: Names): MissionStatusFields {
  return {
    status: row.status,
    validation: validationOf(row),
    claim: row.claimUserId === null ? null : claimOf(row, names),
    result: row.result === null ? null : parseJson(row.result, MissionResultSchema),
    dropReason: row.dropReason,
    closedAt: row.closedAt,
  }
}

function toMission(row: MissionRow, tags: readonly string[], names: Names): Mission {
  return missionFromFields(
    { ...summaryCoreOf(row, tags, names), prompt: row.prompt },
    statusFieldsOf(row, names),
  )
}

/**
 * Résumé de la file : même reconstruction par statut (incohérence détectée de la même façon), sans le
 * prompt, qui n'est pas lu ; la chaîne vide ne sort pas d'ici (`toMissionSummary` l'écarte).
 */
function toSummary(
  row: SummaryRow,
  tags: readonly string[],
  names: Names,
  prerequisites: readonly MissionPrerequisite[],
): MissionSummary {
  const mission = missionFromFields(
    { ...summaryCoreOf(row, tags, names), prompt: '' },
    statusFieldsOf(row, names),
  )
  return toMissionSummary(toMissionView(mission, prerequisites))
}

function toEvent(row: EventRow, names: Names): MissionEvent {
  return {
    missionId: row.missionId,
    missionSlug: row.missionSlug,
    missionTitle: row.missionTitle,
    at: row.at,
    actor: eventActorFromRow(row, names),
    type: row.type,
    detail: row.detail,
  }
}

function eventActorFromRow(row: EventRow, names: Names): MissionEventActor {
  if (row.actorSystem !== null || row.actorUserId === null) return { system: 'job' }
  return (
    sessionOf(names, row.actorUserId, row.actorSessionLabel, row.actorRepo) ?? {
      userId: row.actorUserId,
    }
  )
}

/** Tags de plusieurs missions en une requête, dans l'ordre saisi. */
async function tagsIn(
  db: Db,
  missionIds: readonly string[],
): Promise<ReadonlyMap<string, string[]>> {
  const byMission = new Map<string, string[]>()
  if (missionIds.length === 0) return byMission
  const rows = await db
    .select({ missionId: missionTags.missionId, tag: missionTags.tag })
    .from(missionTags)
    .where(inArray(missionTags.missionId, [...missionIds]))
    .orderBy(asc(missionTags.missionId), asc(missionTags.position))
  for (const { missionId, tag } of rows) {
    byMission.set(missionId, [...(byMission.get(missionId) ?? []), tag])
  }
  return byMission
}

/** Tags et noms d'un lot de lignes, chargés en une requête chacun. */
async function relationsIn(
  db: Db,
  rows: readonly SummaryRow[],
): Promise<{ tags: ReadonlyMap<string, string[]>; names: Names }> {
  return {
    tags: await tagsIn(
      db,
      rows.map((row) => row.id),
    ),
    names: await userNamesIn(
      db,
      rows.flatMap((row) => [row.originUserId, row.freshnessUserId, row.claimUserId]),
    ),
  }
}

async function loadAll(db: Db, rows: readonly MissionRow[]): Promise<Mission[]> {
  const { tags, names } = await relationsIn(db, rows)
  return rows.map((row) => toMission(row, tags.get(row.id) ?? [], names))
}

async function loadSummaries(db: Db, rows: readonly SummaryRow[]): Promise<MissionSummary[]> {
  const { tags, names } = await relationsIn(db, rows)
  const prerequisites = await prerequisitesIn(
    db,
    rows.map((row) => row.id),
  )
  return rows.map((row) =>
    toSummary(row, tags.get(row.id) ?? [], names, prerequisites.get(row.id) ?? []),
  )
}

async function load(db: Db, row: MissionRow): Promise<Mission> {
  const [mission] = await loadAll(db, [row])
  if (mission === undefined) throw new Error(`Mission ${row.id} illisible`)
  return mission
}

// ── Écriture : domaine → ligne ───────────────────────────────────────────────

/**
 * Écrit le résultat d'une transition : mission mise à jour (ou supprimée, pour un rejet) et son
 * événement. Jeton de réservation : `tokenHash` le remplace (prise) ; sans réservation il est effacé ;
 * sinon (fraîcheur) il est conservé.
 */
async function persist(db: Db, result: Transition, tokenHash?: string): Promise<void> {
  if (result.kind === 'deleted') {
    await db.delete(missions).where(eq(missions.id, result.event.missionId))
  } else {
    const { mission } = result
    await db
      .update(missions)
      .set({
        ...lifecycleColumns(mission),
        ...tokenColumn(mission, tokenHash),
      })
      .where(eq(missions.id, mission.id))
  }
  await appendEvent(db, result.event)
}

function tokenColumn(mission: Mission, tokenHash: string | undefined) {
  if (mission.claim === null) return { claimTokenHash: null }
  return tokenHash === undefined ? {} : { claimTokenHash: tokenHash }
}

// ── Requêtes ─────────────────────────────────────────────────────────────────

/** Entrée dans le lot (`batchEntryAt` du domaine). */
const BATCH_ENTRY_AT = sql`coalesce(${missions.batchedAt}, ${missions.createdAt}) collate "C"`
/** Ordre de `compareBatchEntry` (domaine) : entrée dans le lot, puis `id`, octet par octet. */
const BATCH_ENTRY_ORDER = [BATCH_ENTRY_AT, sql`${missions.id} collate "C"`]

async function findVisibleIn(
  db: Db,
  viewer: Viewer,
  slug: string,
): Promise<MissionRow | undefined> {
  const [row] = await db
    .select()
    .from(missions)
    .where(and(eq(missions.slug, slug), visibleTo(viewer)))
  return row
}

/**
 * Comme `findVisibleIn`, ligne VERROUILLÉE jusqu'à la fin de la transaction `tx` : une écriture
 * concurrente sur la même mission attend, puis relit l'état écrit par celle-ci.
 */
async function lockVisibleIn(
  tx: Db,
  viewer: Viewer,
  slug: string,
): Promise<MissionRow | undefined> {
  const [row] = await tx
    .select()
    .from(missions)
    .where(and(eq(missions.slug, slug), visibleTo(viewer)))
    .for('update')
  return row
}

/** Ordre de la file : priorité (P1 d'abord), puis ancienneté. */
const QUEUE_ORDER = [asc(missions.priority), asc(missions.createdAt), asc(missions.id)] as const

/** Conditions communes de la file : visibilité, TOUS les tags, repo et lot s'ils sont donnés. */
function queueConditions(
  db: Db,
  viewer: Viewer,
  filters: Omit<MissionQuery, 'statuses' | 'batchId' | 'archiveLimit'> & {
    readonly batchId?: string | null
  },
): SQL[] {
  const conditions = [visibleTo(viewer)]
  for (const tag of filters.tags) {
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(missionTags)
          .where(and(eq(missionTags.missionId, missions.id), eq(missionTags.tag, tag))),
      ),
    )
  }
  if (filters.repo !== null) conditions.push(eq(missions.codeRefRepo, filters.repo))
  if (filters.batchId != null) conditions.push(eq(missions.originBatchId, filters.batchId))
  return conditions
}

/**
 * Lots des missions visibles dont le statut est dans `statuses` (l'onglet affiché), quels que
 * soient les autres filtres : même règle que `toMissionBatchFacets` (au plus
 * `MISSION_BATCH_FACET_LIMIT`, entrée la plus récente en tête). Le statut ne sert qu'à choisir
 * les lots (et leur ordre) : le libellé est celui de la première mission visible du lot, tous
 * statuts, donc stable d'un onglet à l'autre (comme `batchOrigin`). Deux lectures : les lots
 * retenus (agrégat borné), puis la première mission de chacun (`DISTINCT ON`).
 */
async function batchFacetsIn(
  db: Db,
  viewer: Viewer,
  statuses: readonly MissionStatus[],
): Promise<readonly MissionBatchFacet[]> {
  if (statuses.length === 0) return []
  const inTab = inArray(missions.status, [...statuses])
  const visibleInBatch = and(visibleTo(viewer), inTab, isNotNull(missions.originBatchId))
  const lots = await db
    .select({ batchId: missions.originBatchId })
    .from(missions)
    .where(visibleInBatch)
    .groupBy(missions.originBatchId)
    .orderBy(desc(sql`max(${BATCH_ENTRY_AT})`), sql`${missions.originBatchId} collate "C"`)
    .limit(MISSION_BATCH_FACET_LIMIT)
  const batchIds = lots.flatMap(({ batchId }) => (batchId === null ? [] : [batchId]))
  if (batchIds.length === 0) return []
  const firsts = await db
    .selectDistinctOn([missions.originBatchId], {
      batchId: missions.originBatchId,
      label: missions.originLabel,
    })
    .from(missions)
    .where(and(visibleTo(viewer), inArray(missions.originBatchId, batchIds)))
    .orderBy(missions.originBatchId, ...BATCH_ENTRY_ORDER)
  const labels = new Map(firsts.map(({ batchId, label }) => [batchId, label]))
  return batchIds.flatMap((batchId) => {
    const label = labels.get(batchId)
    return label === undefined ? [] : [{ batchId, label }]
  })
}

/**
 * La prochaine mission prête et hors attente (aucun prérequis non terminé) : la plus prioritaire,
 * puis la plus ancienne, qui correspond aux filtres (lot, approbation humaine compris).
 */
async function nextReadyIn(
  tx: Db,
  viewer: Viewer,
  filters: NextFilters,
  skipped: readonly string[],
): Promise<MissionRow | undefined> {
  const conditions = [
    eq(missions.status, 'ready'),
    ...queueConditions(tx, viewer, {
      tags: filters.tags,
      repo: filters.repo,
      batchId: filters.batchId ?? null,
    }),
    noPendingPrerequisite(tx),
  ]
  if (filters.approvedOnly === true) conditions.push(humanApproved())
  if (skipped.length > 0) conditions.push(notInArray(missions.id, [...skipped]))
  // SKIP LOCKED : une mission en train d'être prise par une autre transaction est sautée.
  const [row] = await tx
    .select()
    .from(missions)
    .where(and(...conditions))
    .orderBy(...QUEUE_ORDER)
    .limit(1)
    .for('update', { skipLocked: true })
  return row
}

/**
 * Borne des missions archivées : seules les `archiveLimit` closes le plus récemment restent ; les
 * missions ouvertes ne sont pas bornées (elles expirent à 14 jours). Tri d'affichage inchangé.
 */
function archiveBound(db: Db, query: MissionQuery, conditions: readonly SQL[]): SQL[] {
  const archived = query.statuses.filter((status) =>
    MISSION_FILTER_STATUSES.archived.includes(status),
  )
  if (query.archiveLimit === null || archived.length === 0) return []
  const recent = db
    .select({ id: missions.id })
    .from(missions)
    .where(and(inArray(missions.status, archived), ...conditions))
    .orderBy(desc(missions.closedAt), desc(missions.id))
    .limit(query.archiveLimit)
  const bound = or(notInArray(missions.status, archived), inArray(missions.id, recent))
  return bound === undefined ? [] : [bound]
}

async function statusCountsIn(db: Db, conditions: readonly SQL[]): Promise<MissionStatusCounts> {
  const rows = await db
    .select({ status: missions.status, total: count() })
    .from(missions)
    .where(and(...conditions))
    .groupBy(missions.status)
  const counts = emptyStatusCounts()
  for (const row of rows) counts[row.status] = row.total
  return counts
}

/** Applique une commande du job et l'écrit ; null si le domaine la refuse. */
async function applyJob(
  tx: Db,
  mission: Mission,
  command: MissionCommand,
  now: Date,
): Promise<JobTransition | null> {
  const result = transition(mission, command, JOB, now)
  if (!result.ok) return null
  const { value } = result
  if (value.kind !== 'updated') throw new Error(`${command.type} ne supprime pas de mission`)
  await persist(tx, value)
  return value
}

/**
 * Une mission prête dont tous les prérequis sont terminés, mais qui n'a pas été débloquée depuis le
 * dernier d'entre eux (validée après coup, ou croisement avec un `complete`). Un prérequis déjà
 * terminé à sa création ne compte pas : elle n'a jamais attendu.
 */
async function missedUnblock(
  tx: Db,
  mission: Mission,
  facts: readonly PrerequisiteFact[],
): Promise<boolean> {
  if (mission.status !== 'ready' || facts.length === 0) return false
  if (pendingPrerequisites(facts).length > 0) return false
  const lastDone = facts.reduce((last, fact) => {
    const closedAt = fact.closedAt ?? ''
    return closedAt > last ? closedAt : last
  }, '')
  if (lastDone <= mission.createdAt) return false
  return !(await unblockedSince(tx, mission.id, lastDone))
}

/**
 * Balaye l'échu, dans la transaction en cours : réservations expirées libérées, puis missions non
 * prises arrivées à échéance expirées (une mission prête qui attend un prérequis vivant reste ; un
 * déblocage manqué est appliqué AVANT l'expiration). Chaque changement passe par `transition`
 * (acteur : le job) ; les transitions appliquées sont renvoyées, dans l'ordre.
 */
async function sweepIn(tx: Db, now: Date): Promise<JobTransition[]> {
  const at = isoDate(now)
  const applied: JobTransition[] = []
  const record = (result: JobTransition | null): JobTransition | null => {
    if (result !== null) applied.push(result)
    return result
  }
  // Lignes verrouillées puis chargées en lot (tags et noms : une requête chacun). SKIP LOCKED : une
  // mission tenue par une transaction concurrente est laissée au prochain balayage. Un refus du
  // domaine (échéance comparée de la même façon, `<=`) signalerait une divergence entre la requête
  // et `transition`, sans raison de bloquer la prise en cours : la mission est laissée.
  const claimed = await tx
    .select()
    .from(missions)
    .where(and(eq(missions.status, 'in_progress'), lte(missions.claimExpiresAt, at)))
    .orderBy(asc(missions.id))
    .for('update', { skipLocked: true })
  for (const mission of await loadAll(tx, claimed)) {
    record(await applyJob(tx, mission, { type: 'expireClaim' }, now))
  }
  // Une mission prête qui attend un prérequis vivant n'est pas verrouillée : un `complete` en cours
  // sur ce prérequis pourra la débloquer sans attendre le balayage (ordre des verrous).
  const dueRows = await tx
    .select()
    .from(missions)
    .where(
      and(
        lte(missions.expiresAt, at),
        or(eq(missions.status, 'draft'), and(eq(missions.status, 'ready'), noLivePrerequisite(tx))),
      ),
    )
    .orderBy(asc(missions.id))
    .for('update', { skipLocked: true })
  const due = await loadAll(tx, dueRows)
  const prerequisiteIds = await prerequisiteIdsIn(
    tx,
    due.map((mission) => mission.id),
  )
  for (const mission of due) {
    // Seule une mission prête attend ses prérequis : un brouillon expire sans eux.
    const facts =
      mission.status === 'ready'
        ? await tryLockPrerequisites(tx, prerequisiteIds.get(mission.id) ?? [])
        : []
    if (facts === null) continue
    const pending = pendingPrerequisites(facts).length
    const unblocked = (await missedUnblock(tx, mission, facts))
      ? record(await applyJob(tx, mission, { type: 'unblock', pendingPrerequisites: pending }, now))
      : null
    record(
      await applyJob(
        tx,
        unblocked?.mission ?? mission,
        { type: 'expire', livePrerequisites: livePrerequisites(facts).length },
        now,
      ),
    )
  }
  return applied
}

/**
 * Déblocage des dépendantes prêtes d'une mission qui vient de passer à `done`, dans la transaction de
 * son `complete` : le domaine refuse (`prerequisites-pending`) celles qui attendent encore un autre
 * prérequis ; seules celles dont c'était le dernier sont débloquées.
 */
async function unblockDependentsIn(
  tx: Db,
  prerequisiteId: string,
  now: Date,
): Promise<JobTransition[]> {
  const unblocked: JobTransition[] = []
  for (const mission of await loadAll(tx, await lockReadyDependents(tx, prerequisiteId))) {
    const pending = pendingPrerequisites(await prerequisiteFactsOf(tx, mission.id)).length
    const result = await applyJob(
      tx,
      mission,
      { type: 'unblock', pendingPrerequisites: pending },
      now,
    )
    if (result !== null) unblocked.push(result)
  }
  return unblocked
}

/**
 * `next` : missions sautées au plus parce qu'un prérequis a changé entre la sélection et son verrou,
 * avant de répondre « file vide » (chaque saut suit une transition concurrente réelle).
 */
const NEXT_SKIPS = 5

/**
 * Prise dans la transaction en cours. Par slug : les prérequis puis la mission ont été verrouillés
 * en tout premier, avant le balayage (ordre des verrous). `next` : la requête exclut déjà les
 * missions en attente ; les prérequis sont relus sous verrou pour que le domaine décide sur des faits
 * verrouillés. Un prérequis rouvert entre-temps (`prerequisites-pending`) fait sauter la mission,
 * jamais refuser la prise : `next` passe à la suivante.
 */
async function takeIn(
  tx: Db,
  write: TakeWrite,
  slugFacts: readonly PrerequisiteFact[],
): Promise<TakeOutcome> {
  const { viewer, target } = write
  if ('slug' in target) {
    const row = await lockVisibleIn(tx, viewer, target.slug)
    if (row === undefined) return { kind: 'not-found' }
    return takeRow(tx, write, row, slugFacts)
  }
  const skipped: string[] = []
  while (skipped.length < NEXT_SKIPS) {
    const row = await nextReadyIn(tx, viewer, target.next, skipped)
    if (row === undefined) return { kind: 'empty' }
    const outcome = await takeRow(tx, write, row, await lockPrerequisitesOf(tx, row.id))
    if (outcome.kind !== 'refused' || outcome.error.rejection !== 'prerequisites-pending') {
      return outcome
    }
    skipped.push(row.id)
  }
  return { kind: 'empty' }
}

/** `take` du domaine sur une mission verrouillée, avec ses prérequis lus sous verrou. */
async function takeRow(
  tx: Db,
  write: TakeWrite,
  row: MissionRow,
  facts: readonly PrerequisiteFact[],
): Promise<TakeOutcome> {
  const { session, tokenHash, at } = write
  const result = transition(
    await load(tx, row),
    { type: 'take', pendingPrerequisites: pendingPrerequisites(facts).length },
    { kind: 'session', session },
    at,
  )
  if (!result.ok) return { kind: 'refused', error: result.error }
  const { value } = result
  if (value.kind !== 'updated' || value.mission.status !== 'in_progress') {
    throw new Error('take doit produire une mission en cours')
  }
  await persist(tx, value, tokenHash)
  return { kind: 'taken', mission: value.mission, event: value.event }
}

/** Un prérequis revu a disparu, ou changé de statut ou de lot, depuis la revue. */
function prerequisitesChanged(
  reviewed: readonly FoundPrerequisite[],
  locked: readonly FoundPrerequisite[],
): boolean {
  const lockedById = new Map(locked.map((found) => [found.id, found]))
  return reviewed.some((found) => {
    const now = lockedById.get(found.id)
    return now?.status !== found.status || now.batchId !== found.batchId
  })
}

/** Commande complète : le fait du rejet (dépendantes) est compté sous le verrou de la mission. */
async function withFacts(
  tx: Db,
  missionId: string,
  command: ApplyCommand,
): Promise<MissionCommand> {
  if (command.type !== 'reject') return command
  return { ...command, dependents: await dependentCountOf(tx, missionId) }
}

/** La session détentrice d'une mission en cours doit présenter le jeton remis à la prise. */
function holdsToken(row: MissionRow, mission: Mission, actor: MissionActor, hash: string | null) {
  if (actor.kind !== 'session' || mission.status !== 'in_progress') return true
  if (!isSameSession(mission.claim.session, actor.session)) return true
  return hash !== null && row.claimTokenHash === hash
}

// ── Store ────────────────────────────────────────────────────────────────────

export class DrizzleMissionStore implements MissionStore {
  private readonly db: Db

  constructor(db: Db) {
    this.db = db
  }

  create(
    mission: DraftMission | ReadyMission,
    event: MissionEvent,
    prerequisites: readonly FoundPrerequisite[] = [],
  ): Promise<CreateResult> {
    return this.db.transaction(async (tx): Promise<CreateResult> => {
      // Prérequis relus sous verrou AVANT l'insertion (ordre des verrous) : changés depuis la
      // revue, rien n'est écrit et le cas d'usage les revoit (jamais d'erreur de clé étrangère).
      const locked = await lockFound(
        tx,
        prerequisites.map((prerequisite) => prerequisite.id),
      )
      if (prerequisitesChanged(prerequisites, locked)) {
        return { kind: 'prerequisites-changed', found: locked }
      }
      // Slug déjà pris, y compris par une création concurrente : pas d'erreur.
      const inserted = await tx
        .insert(missions)
        .values(missionRow(mission))
        .onConflictDoNothing({ target: missions.slug })
        .returning({ id: missions.id })
      if (inserted.length === 0) return { kind: 'slug-taken' }
      await insertTags(tx, mission.id, mission.tags)
      await insertDependencies(
        tx,
        mission.id,
        prerequisites.map((prerequisite) => prerequisite.id),
      )
      await appendEvent(tx, event)
      return { kind: 'created' }
    })
  }

  dependencies(viewer: Viewer, slugs: readonly string[]): Promise<readonly FoundPrerequisite[]> {
    return dependenciesIn(this.db, viewer, slugs)
  }

  async prerequisites(missionId: string): Promise<readonly MissionPrerequisite[]> {
    return (await prerequisitesIn(this.db, [missionId])).get(missionId) ?? []
  }

  async facets(
    viewer: Viewer,
    batchId: string | null,
    statuses: readonly MissionStatus[],
  ): Promise<MissionFacets> {
    if (statuses.length === 0) return toMissionFacets([], [], [])
    const conditions = [
      inArray(missions.status, [...statuses]),
      ...queueConditions(this.db, viewer, { tags: [], repo: null, batchId }),
    ]
    const tags = await this.db
      .selectDistinct({ tag: missionTags.tag })
      .from(missionTags)
      .innerJoin(missions, eq(missions.id, missionTags.missionId))
      .where(and(...conditions))
    const repos = await this.db
      .selectDistinct({ repo: missions.codeRefRepo })
      .from(missions)
      .where(and(...conditions))
    return toMissionFacets(
      tags.map(({ tag }) => tag),
      repos.map(({ repo }) => repo),
      await batchFacetsIn(this.db, viewer, statuses),
    )
  }

  async batchOrigin(viewer: Viewer, batchId: string): Promise<MissionBatchOrigin | null> {
    const conditions = queueConditions(this.db, viewer, { tags: [], repo: null, batchId })
    const [first] = await this.db
      .select({
        label: missions.originLabel,
        userId: missions.originUserId,
        userName: users.name,
        sessionLabel: missions.originSessionLabel,
        sessionRepo: missions.originRepo,
        repo: missions.codeRefRepo,
        commit: missions.codeRefCommit,
        createdAt: missions.createdAt,
      })
      .from(missions)
      .leftJoin(users, eq(users.id, missions.originUserId))
      .where(and(...conditions))
      .orderBy(...BATCH_ENTRY_ORDER)
      .limit(1)
    if (first === undefined) return null
    const names: Names = new Map(
      first.userId !== null && first.userName !== null ? [[first.userId, first.userName]] : [],
    )
    return {
      label: first.label,
      session: sessionOf(names, first.userId, first.sessionLabel, first.sessionRepo),
      repo: first.repo,
      commit: first.commit,
      createdAt: first.createdAt,
      counts: await statusCountsIn(this.db, conditions),
    }
  }

  async list(viewer: Viewer, query: MissionQuery): Promise<MissionRows> {
    const conditions = queueConditions(this.db, viewer, query)
    const rows =
      query.statuses.length === 0
        ? []
        : await this.db
            .select(SUMMARY_COLUMNS)
            .from(missions)
            .where(
              and(
                inArray(missions.status, [...query.statuses]),
                ...conditions,
                ...archiveBound(this.db, query, conditions),
              ),
            )
            .orderBy(...QUEUE_ORDER)
    return {
      missions: await loadSummaries(this.db, rows),
      statusCounts: await statusCountsIn(this.db, conditions),
    }
  }

  update(write: UpdateWrite): Promise<UpdateResult> {
    const { viewer, slug, expectedUpdatedAt, changes, at } = write
    return this.db.transaction(async (tx): Promise<UpdateResult> => {
      const row = await lockVisibleIn(tx, viewer, slug)
      if (row === undefined) return { kind: 'not-found' }
      if (row.updatedAt !== expectedUpdatedAt) return { kind: 'conflict', updatedAt: row.updatedAt }
      const mission = await load(tx, row)
      if (mission.status !== 'draft' && mission.status !== 'ready') {
        return { kind: 'not-editable', status: mission.status }
      }
      const { batchId } = mission.origin
      if (batchId !== changes.batchId) {
        // Liens lus sous le verrou de la mission : une création qui la cite la tient en `FOR SHARE`,
        // elle est donc terminée (comptée ici), ou relira le lot changé (`prerequisitesChanged`).
        const prerequisites = (await prerequisiteIdsIn(tx, [row.id])).get(row.id) ?? []
        const links = prerequisites.length + (await dependentCountOf(tx, row.id))
        const violations = reviewBatchChange(batchId, changes.batchId, links)
        if (violations.length > 0) return { kind: 'rejected', violations }
      }
      // Règle du domaine : une mission prête validée repasse à valider. Rien de changé : rien d'écrit.
      const edited = applyEdit(mission, changes, viewer.userId, at)
      if (edited === null) return { kind: 'updated', mission, event: null }
      const updated = { ...edited.mission, suspicious: changes.suspicious }
      await tx
        .update(missions)
        .set({
          ...lifecycleColumns(updated),
          title: updated.title,
          summary: updated.summary,
          prompt: updated.prompt,
          priority: updated.priority,
          originBatchId: updated.origin.batchId,
          batchedAt: updated.batchedAt,
          suspicious: updated.suspicious,
        })
        .where(eq(missions.id, row.id))
      await tx.delete(missionTags).where(eq(missionTags.missionId, row.id))
      await insertTags(tx, row.id, updated.tags)
      await appendEvent(tx, edited.event)
      return { kind: 'updated', mission: updated, event: edited.event }
    })
  }

  userName(userId: string): Promise<string | null> {
    return userNameIn(this.db, userId)
  }

  async userNames(userIds: readonly string[]): Promise<Readonly<Record<string, string>>> {
    return Object.fromEntries(await userNamesIn(this.db, userIds))
  }

  async findBySlug(viewer: Viewer, slug: string): Promise<Mission | null> {
    const row = await findVisibleIn(this.db, viewer, slug)
    return row === undefined ? null : load(this.db, row)
  }

  async events(missionId: string): Promise<readonly MissionEvent[]> {
    const rows = await this.db
      .select()
      .from(missionEvents)
      .where(eq(missionEvents.missionId, missionId))
      .orderBy(asc(missionEvents.id))
    const names = await userNamesIn(
      this.db,
      rows.map((row) => row.actorUserId),
    )
    return rows.map((row) => toEvent(row, names))
  }

  take(write: TakeWrite): Promise<TakeResult> {
    const { target } = write
    return this.db.transaction(async (tx): Promise<TakeResult> => {
      // Par slug : prérequis verrouillés en premier, puis la cible, avant que le balayage ne tienne
      // quoi que ce soit. Sinon deux prises par slug s'interbloquent : le balayage de l'une
      // (SKIP LOCKED) tient la cible de l'autre, et chacune attend la sienne. Le balayage ne fait
      // ensuite que sauter ce qu'il ne peut pas verrouiller : il n'attend jamais.
      const slugFacts = 'slug' in target ? await lockPrerequisitesOfSlug(tx, target.slug) : []
      if ('slug' in target) await lockVisibleIn(tx, write.viewer, target.slug)
      const swept = await sweepIn(tx, write.at)
      return { ...(await takeIn(tx, write, slugFacts)), swept }
    })
  }

  apply(write: ApplyWrite): Promise<ApplyResult> {
    const { viewer, slug, command, actor, tokenHash, expectedUpdatedAt, at } = write
    return this.db.transaction(async (tx): Promise<ApplyResult> => {
      const row = await lockVisibleIn(tx, viewer, slug)
      if (row === undefined) return { kind: 'not-found' }
      // Garde lue dans la même transaction que l'écriture, sous verrou : pas de fenêtre entre les deux.
      if (expectedUpdatedAt !== undefined && row.updatedAt !== expectedUpdatedAt) {
        return { kind: 'conflict', updatedAt: row.updatedAt }
      }
      const mission = await load(tx, row)
      // Le jeton d'abord : sans lui, la session n'apprend rien des règles appliquées.
      if (!holdsToken(row, mission, actor, tokenHash)) return { kind: 'token-mismatch' }
      const result = transition(mission, await withFacts(tx, row.id, command), actor, at)
      if (!result.ok) return { kind: 'refused', error: result.error }
      const { value } = result
      await persist(tx, value)
      const unblocked =
        value.kind === 'updated' && value.mission.status === 'done'
          ? await unblockDependentsIn(tx, value.mission.id, at)
          : []
      return { kind: 'applied', transition: value, unblocked }
    })
  }

  renew(write: RenewWrite): Promise<RenewResult> {
    const { viewer, slug, session, tokenHash, at } = write
    return this.db.transaction(async (tx): Promise<RenewResult> => {
      const row = await lockVisibleIn(tx, viewer, slug)
      if (row === undefined) return { kind: 'not-found' }
      const mission = await load(tx, row)
      if (!holdsToken(row, mission, { kind: 'session', session }, tokenHash)) {
        return { kind: 'token-mismatch' }
      }
      const result = renewClaim(mission, session, at)
      if (!result.ok) return { kind: 'refused', error: result.error }
      // `updated_at` reste inchangé : c'est la garde de concurrence de « Modifier », qu'un
      // heartbeat ne doit pas périmer.
      await tx
        .update(missions)
        .set({ claimExpiresAt: result.value.claim.expiresAt })
        .where(eq(missions.id, row.id))
      return { kind: 'renewed', mission: result.value }
    })
  }

  purgeBatch(write: PurgeBatchWrite): Promise<PurgeBatchResult> {
    const { viewer, batchId, userId, at } = write
    return this.db.transaction(async (tx): Promise<PurgeBatchResult> => {
      // Missions visibles du lot, verrouillées : aucune transition concurrente ne les change entre
      // la règle et la suppression (un `take` attend, puis ne trouve plus la mission).
      const rows = await tx
        .select()
        .from(missions)
        .where(and(eq(missions.originBatchId, batchId), visibleTo(viewer)))
        .orderBy(...BATCH_ENTRY_ORDER)
        .for('update')
      const verdict = canPurgeBatch(rows)
      if (verdict.ok) {
        const ids = rows.map((row) => row.id)
        const events = rows.map((row) => purgedEvent(row, userId, at))
        // L'historique reste (append-only, sans clé étrangère) ; les dépendances d'abord :
        // `prerequisite_id` est en `ON DELETE RESTRICT`. Les tags partent en cascade.
        for (const event of events) await appendEvent(tx, event)
        await tx.delete(missionDependencies).where(inArray(missionDependencies.missionId, ids))
        await tx.delete(missions).where(inArray(missions.id, ids))
        return { kind: 'purged', events }
      }
      if (verdict.reason === 'batch-empty') return { kind: 'not-found' }
      return { kind: 'refused', verdict }
    })
  }

  expireDue(now: Date): Promise<SweepResult> {
    return this.db.transaction(async (tx) => ({ applied: await sweepIn(tx, now) }))
  }
}
