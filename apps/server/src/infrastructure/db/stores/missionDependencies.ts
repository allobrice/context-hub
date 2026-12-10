/**
 * Prérequis des missions (`mission_dependencies`) : écriture à la création, lectures groupées et
 * FAITS lus pour le cycle de vie (prérequis non terminés, vivants). Aucune règle ici : le domaine
 * décide (`transition`) à partir de ces faits.
 *
 * Ordre des verrous : toujours le prérequis AVANT sa dépendante, pour éviter les interblocages.
 * - `complete` verrouille le prérequis (`FOR UPDATE`), puis ses dépendantes prêtes (déblocage) ;
 * - `create` verrouille les prérequis (`FOR SHARE`) avant d'insérer la dépendante, et `reject`
 *   compte les dépendantes sous le verrou de la mission rejetée : les deux sont sérialisés ;
 * - `take` par slug verrouille les prérequis (`FOR SHARE`) AVANT tout le reste, balayage compris ;
 * - le balayage ne verrouille pas (même en `SKIP LOCKED`) une mission prête qui a un prérequis
 *   vivant (`noLivePrerequisite`) : il ne tient donc jamais une dépendante qu'un `complete` en cours
 *   voudrait débloquer. Ses prérequis sont relus en `SKIP LOCKED` (un prérequis tenu ailleurs : la
 *   mission est laissée au prochain balayage) ;
 * - `next` exclut les missions dont un prérequis n'est pas terminé (`noPendingPrerequisite`).
 * Ces exclusions sont évaluées sur l'instantané de la requête : un prérequis qui change d'état dans
 * l'intervalle peut encore, en théorie, provoquer un interblocage, que Postgres détecte et annule
 * (erreur, jamais d'état incohérent).
 */
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { ScopeKind } from '@context-hub/domain/context/types.ts'
import {
  LIVE_PREREQUISITE_STATUSES,
  type MissionPrerequisite,
} from '@context-hub/domain/missions/dependencies.ts'

import type { FoundPrerequisite } from '../../../application/ports/MissionStore.ts'
import type { Viewer } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { missionDependencies, missionEvents, missions } from '../schema.ts'
import { repoVisibleIn, scopeOf, visibleIn } from './scopeRecords.ts'

/** Prérequis tel qu'il compte pour le cycle de vie : de quoi appliquer les règles du domaine. */
export interface PrerequisiteFact extends MissionPrerequisite {
  readonly closedAt: string | null
}

const FACT_COLUMNS = {
  slug: missions.slug,
  title: missions.title,
  status: missions.status,
  closedAt: missions.closedAt,
}

const prerequisite = alias(missions, 'prerequisite')

const FOUND_COLUMNS = {
  id: missions.id,
  slug: missions.slug,
  batchId: missions.originBatchId,
  status: missions.status,
  scopeKind: missions.scopeKind,
  scopeValue: missions.scopeValue,
}

function toFound(row: {
  readonly id: string
  readonly slug: string
  readonly batchId: string | null
  readonly status: FoundPrerequisite['status']
  readonly scopeKind: ScopeKind
  readonly scopeValue: string
}): FoundPrerequisite {
  const { scopeKind, scopeValue, ...found } = row
  return { ...found, scope: scopeOf(scopeKind, scopeValue) }
}

export async function insertDependencies(
  db: Db,
  missionId: string,
  prerequisiteIds: readonly string[],
): Promise<void> {
  if (prerequisiteIds.length === 0) return
  await db
    .insert(missionDependencies)
    .values(prerequisiteIds.map((prerequisiteId) => ({ missionId, prerequisiteId })))
}

/** Portée de la mission, puis accès repo : repo du code et, en portée `project`, repo de la portée. */
export function missionVisibleTo(viewer: Viewer): SQL {
  const scoped = visibleIn({ kind: missions.scopeKind, value: missions.scopeValue }, viewer)
  if (viewer.repoAccess.kind === 'unrestricted') return scoped
  const codeRepo = repoVisibleIn(missions.codeRefRepo, missions.createdBy, viewer)
  const scopeRepo = repoVisibleIn(missions.scopeValue, missions.createdBy, viewer)
  return sql`(${scoped} and ${codeRepo} and (${missions.scopeKind} <> 'project' or ${scopeRepo}))`
}

/** Missions visibles du viewer parmi ces slugs : de quoi relire les dépendances demandées. */
export async function dependenciesIn(
  db: Db,
  viewer: Viewer,
  slugs: readonly string[],
): Promise<FoundPrerequisite[]> {
  if (slugs.length === 0) return []
  const rows = await db
    .select(FOUND_COLUMNS)
    .from(missions)
    .where(and(inArray(missions.slug, [...slugs]), missionVisibleTo(viewer)))
  return rows.map(toFound)
}

/**
 * Prérequis revus, relus sous verrou (`FOR SHARE`) dans la transaction de la création : un
 * `complete`, un abandon ou un rejet concurrent se termine avant, et aucun ne peut plus les changer
 * avant la fin de la création. Ceux qui ont disparu sont absents.
 */
export async function lockFound(
  tx: Db,
  prerequisiteIds: readonly string[],
): Promise<FoundPrerequisite[]> {
  if (prerequisiteIds.length === 0) return []
  const rows = await tx
    .select(FOUND_COLUMNS)
    .from(missions)
    .where(inArray(missions.id, [...prerequisiteIds]))
    .orderBy(asc(missions.id))
    .for('share')
  return rows.map(toFound)
}

/** Nombre de missions qui dépendent de celle-ci (fait du rejet, lu sous le verrou de la mission). */
export async function dependentCountOf(db: Db, missionId: string): Promise<number> {
  const rows = await db
    .select({ missionId: missionDependencies.missionId })
    .from(missionDependencies)
    .where(eq(missionDependencies.prerequisiteId, missionId))
  return rows.length
}

/**
 * Prérequis de plusieurs missions en UNE requête (pas de N+1 dans la file), par ancienneté. Tous les
 * prérequis sont lus, visibles ou non du lecteur : l'attente doit refléter le lot entier.
 */
export async function prerequisitesIn(
  db: Db,
  missionIds: readonly string[],
): Promise<ReadonlyMap<string, MissionPrerequisite[]>> {
  const byMission = new Map<string, MissionPrerequisite[]>()
  if (missionIds.length === 0) return byMission
  const rows = await db
    .select({
      missionId: missionDependencies.missionId,
      slug: prerequisite.slug,
      title: prerequisite.title,
      status: prerequisite.status,
    })
    .from(missionDependencies)
    .innerJoin(prerequisite, eq(prerequisite.id, missionDependencies.prerequisiteId))
    .where(inArray(missionDependencies.missionId, [...missionIds]))
    .orderBy(asc(missionDependencies.missionId), asc(prerequisite.createdAt), asc(prerequisite.id))
  for (const { missionId, ...prereq } of rows) {
    byMission.set(missionId, [...(byMission.get(missionId) ?? []), prereq])
  }
  return byMission
}

/**
 * Condition de `next` : aucun prérequis non terminé. Évaluée dans la requête qui verrouille la
 * mission : un prérequis en cours de `complete` (non validé) la laisse en attente.
 */
export function noPendingPrerequisite(db: Db): SQL {
  return notExists(
    db
      .select({ id: prerequisite.id })
      .from(missionDependencies)
      .innerJoin(prerequisite, eq(prerequisite.id, missionDependencies.prerequisiteId))
      .where(and(eq(missionDependencies.missionId, missions.id), ne(prerequisite.status, 'done'))),
  )
}

/**
 * Condition du balayage : aucun prérequis vivant (à valider, prêt, en cours). Une mission prête qui
 * attend n'est ni expirée ni même verrouillée (voir l'ordre des verrous dans l'en-tête).
 */
export function noLivePrerequisite(db: Db): SQL {
  return notExists(
    db
      .select({ id: prerequisite.id })
      .from(missionDependencies)
      .innerJoin(prerequisite, eq(prerequisite.id, missionDependencies.prerequisiteId))
      .where(
        and(
          eq(missionDependencies.missionId, missions.id),
          inArray(prerequisite.status, [...LIVE_PREREQUISITE_STATUSES]),
        ),
      ),
  )
}

/** Approuvée par un humain (`isHumanApproved`) : validée, ou créée par un humain (sans session). */
export function humanApproved(): SQL {
  const approved = or(
    isNotNull(missions.validationBy),
    isNull(missions.originUserId),
    isNull(missions.originSessionLabel),
  )
  if (approved === undefined) throw new Error('condition d’approbation vide')
  return approved
}

/**
 * Prérequis de la mission `slug`, verrouillés en `FOR SHARE` jusqu'à la fin de la transaction : un
 * `complete` en cours sur l'un d'eux se termine avant la lecture. À appeler AVANT de verrouiller la
 * mission elle-même (ordre des verrous, voir l'en-tête).
 */
export function lockPrerequisitesOfSlug(tx: Db, slug: string): Promise<PrerequisiteFact[]> {
  const dependent = alias(missions, 'dependent')
  const ids = tx
    .select({ id: missionDependencies.prerequisiteId })
    .from(missionDependencies)
    .innerJoin(dependent, eq(dependent.id, missionDependencies.missionId))
    .where(eq(dependent.slug, slug))
  return lockFacts(tx, inArray(missions.id, ids), false)
}

/** Prérequis de la mission `missionId`, verrouillés en `FOR SHARE` (mission choisie par `next`). */
export function lockPrerequisitesOf(tx: Db, missionId: string): Promise<PrerequisiteFact[]> {
  return lockFacts(tx, inArray(missions.id, prerequisiteIdsOf(tx, missionId)), false)
}

/**
 * Balayage : prérequis verrouillés en `FOR SHARE SKIP LOCKED`. null si l'un d'eux est tenu par une
 * autre transaction : la mission est laissée au prochain balayage, jamais jugée sur un fait périmé.
 */
export async function tryLockPrerequisites(
  tx: Db,
  prerequisiteIds: readonly string[],
): Promise<PrerequisiteFact[] | null> {
  if (prerequisiteIds.length === 0) return []
  const facts = await lockFacts(tx, inArray(missions.id, [...prerequisiteIds]), true)
  return facts.length === prerequisiteIds.length ? facts : null
}

async function lockFacts(tx: Db, where: SQL, skipLocked: boolean): Promise<PrerequisiteFact[]> {
  return tx
    .select(FACT_COLUMNS)
    .from(missions)
    .where(where)
    .orderBy(asc(missions.id))
    .for('share', skipLocked ? { skipLocked: true } : {})
}

/** Identifiants des prérequis de plusieurs missions (les dépendances ne changent jamais). */
export async function prerequisiteIdsIn(
  db: Db,
  missionIds: readonly string[],
): Promise<ReadonlyMap<string, string[]>> {
  const byMission = new Map<string, string[]>()
  if (missionIds.length === 0) return byMission
  const rows = await db
    .select()
    .from(missionDependencies)
    .where(inArray(missionDependencies.missionId, [...missionIds]))
  for (const { missionId, prerequisiteId } of rows) {
    byMission.set(missionId, [...(byMission.get(missionId) ?? []), prerequisiteId])
  }
  return byMission
}

function prerequisiteIdsOf(db: Db, missionId: string) {
  return db
    .select({ id: missionDependencies.prerequisiteId })
    .from(missionDependencies)
    .where(eq(missionDependencies.missionId, missionId))
}

/**
 * Dépendantes prêtes d'un prérequis, verrouillées (`FOR UPDATE`, dans l'ordre des identifiants)
 * après lui : candidates au déblocage quand il passe à `done`.
 */
export function lockReadyDependents(tx: Db, prerequisiteId: string) {
  const ids = tx
    .select({ id: missionDependencies.missionId })
    .from(missionDependencies)
    .where(eq(missionDependencies.prerequisiteId, prerequisiteId))
  return tx
    .select()
    .from(missions)
    .where(and(eq(missions.status, 'ready'), inArray(missions.id, ids)))
    .orderBy(asc(missions.id))
    .for('update')
}

/**
 * Prérequis d'une dépendante déjà verrouillée, sans verrou sur eux : le verrou de la dépendante
 * sérialise les `complete` concurrents, et chacun lit l'état validé par les autres (READ COMMITTED) :
 * seul le dernier voit tous les prérequis terminés, le déblocage n'a lieu qu'une fois.
 */
export function prerequisiteFactsOf(db: Db, missionId: string): Promise<PrerequisiteFact[]> {
  return db
    .select(FACT_COLUMNS)
    .from(missions)
    .where(inArray(missions.id, prerequisiteIdsOf(db, missionId)))
    .orderBy(asc(missions.id))
}

/** La mission a-t-elle été débloquée depuis `since` (événement `unblocked` daté de `since` ou après) ? */
export async function unblockedSince(db: Db, missionId: string, since: string): Promise<boolean> {
  const [row] = await db
    .select({ id: missionEvents.id })
    .from(missionEvents)
    .where(
      and(
        eq(missionEvents.missionId, missionId),
        eq(missionEvents.type, 'unblocked'),
        gte(missionEvents.at, since),
      ),
    )
    .limit(1)
  return row !== undefined
}
