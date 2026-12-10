/**
 * Lecture et écriture des agrégats « contexte » partagées par les stores : visibilité, hydratation
 * (tags, versions, brouillon, lectures MCP), tags d'un contexte et réindexation plein texte.
 */
import { and, asc, count, desc, eq, gte, inArray, isNotNull, sql, type SQL } from 'drizzle-orm'

import type { Context, ContextVersion } from '@context-hub/domain/context/types.ts'
import { toContextId } from '@context-hub/domain/context/types.ts'
import { titleSortKey } from '@context-hub/domain/library/criteria.ts'

import type { ContextMetadata } from '../../../application/ports/ContextStore.ts'
import type { Viewer } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { contextDrafts, contexts, contextTags, contextVersions, mcpReads, tags } from '../schema.ts'
import type { ContextSearchIndex } from '../search/ContextSearchIndex.ts'
import { repoVisibleIn, scopeColumns, scopeOf, visibleIn } from './scopeRecords.ts'
import { userNamesIn } from './userRecords.ts'

export type ContextRow = typeof contexts.$inferSelect
type VersionRow = typeof contextVersions.$inferSelect
type DraftRow = typeof contextDrafts.$inferSelect

const MCP_READS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Portées : `personal` réservée à son propriétaire ; `team` visible de tous ; `project` selon l'accès
 * repo du viewer (créateur = auteur du contexte).
 */
export function visibleTo(viewer: Viewer): SQL {
  const scoped = visibleIn({ kind: contexts.scopeKind, value: contexts.scopeValue }, viewer)
  if (viewer.repoAccess.kind === 'unrestricted') return scoped
  const repo = repoVisibleIn(contexts.scopeValue, contexts.authorId, viewer)
  return sql`(${scoped} and (${contexts.scopeKind} <> 'project' or ${repo}))`
}

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

function toVersion(row: VersionRow, names: ReadonlyMap<string, string>): ContextVersion {
  return {
    number: row.number,
    content: row.content,
    note: row.note,
    author: names.get(row.authorId) ?? row.authorId,
    createdAt: row.createdAt,
    tokenEstimate: row.tokenEstimate,
  }
}

function draftVersion(row: DraftRow, names: ReadonlyMap<string, string>): ContextVersion {
  return {
    number: row.number,
    content: row.content,
    note: row.note,
    author: names.get(row.authorId) ?? row.authorId,
    createdAt: row.updatedAt,
    tokenEstimate: row.tokenEstimate,
  }
}

/** Tags de chaque contexte, dans l'ordre saisi. */
export async function tagsByContext(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({ contextId: contextTags.contextId, tagName: contextTags.tagName })
    .from(contextTags)
    .where(inArray(contextTags.contextId, [...ids]))
    .orderBy(asc(contextTags.position))
  const grouped = groupBy(rows, (row) => row.contextId)
  return new Map([...grouped].map(([id, group]) => [id, group.map((row) => row.tagName)]))
}

/** Assemble les agrégats du domaine pour `rows`, en conservant leur ordre (4 à 6 requêtes en tout). */
export async function hydrate(db: Db, rows: readonly ContextRow[], now: Date): Promise<Context[]> {
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const tagLists = await tagsByContext(db, ids)

  const published = (
    await db
      .select({ version: contextVersions })
      .from(contextVersions)
      .innerJoin(
        contexts,
        and(
          eq(contextVersions.contextId, contexts.id),
          eq(contextVersions.number, contexts.publishedVersion),
        ),
      )
      .where(inArray(contexts.id, ids))
  ).map((row) => row.version)
  const drafts = await db.select().from(contextDrafts).where(inArray(contextDrafts.contextId, ids))

  const since = isoDate(new Date(now.getTime() - MCP_READS_WINDOW_MS))
  const reads = await db
    .select({ contextId: mcpReads.contextId, reads: count() })
    .from(mcpReads)
    .where(and(inArray(mcpReads.contextId, ids), gte(mcpReads.at, since)))
    .groupBy(mcpReads.contextId)

  const names = await userNamesIn(db, [
    ...rows.map((row) => row.authorId),
    ...published.map((row) => row.authorId),
    ...drafts.map((row) => row.authorId),
  ])
  const publishedById = new Map(published.map((row) => [row.contextId, row]))
  const draftById = new Map(drafts.map((row) => [row.contextId, row]))
  const readsById = new Map(reads.map((row) => [row.contextId, row.reads]))

  return rows.map((row) => {
    const publishedRow = publishedById.get(row.id)
    const draftRow = draftById.get(row.id)
    return {
      id: toContextId(row.id),
      slug: row.slug,
      title: row.title,
      description: row.description,
      collectionId: row.collectionId,
      tags: tagLists.get(row.id) ?? [],
      scope: scopeOf(row.scopeKind, row.scopeValue),
      status: row.status,
      publishedVersion: publishedRow ? toVersion(publishedRow, names) : null,
      draft: draftRow ? draftVersion(draftRow, names) : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      author: names.get(row.authorId) ?? row.authorId,
      mcpReads7d: readsById.get(row.id) ?? 0,
      exposeAsPrompt: row.exposeAsPrompt,
    }
  })
}

/** Versions publiées d'un contexte, de la plus récente à la plus ancienne. */
export async function history(db: Db, contextId: string): Promise<ContextVersion[]> {
  const rows = await db
    .select()
    .from(contextVersions)
    .where(eq(contextVersions.contextId, contextId))
    .orderBy(desc(contextVersions.number))
  const names = await userNamesIn(
    db,
    rows.map((row) => row.authorId),
  )
  return rows.map((row) => toVersion(row, names))
}

/** Version `number` d'un contexte, avec le nom de son auteur. */
export async function versionOf(
  db: Db,
  contextId: string,
  number: number,
): Promise<ContextVersion | null> {
  const [row] = await db
    .select()
    .from(contextVersions)
    .where(and(eq(contextVersions.contextId, contextId), eq(contextVersions.number, number)))
  if (!row) return null
  return toVersion(row, await userNamesIn(db, [row.authorId]))
}

/** Déclare les tags au registre (dernier usage = `at`) et réécrit ceux du contexte, dans l'ordre. */
export async function writeTags(
  db: Db,
  contextId: string,
  names: readonly string[],
  at: Date,
): Promise<void> {
  const unique = [...new Set(names)]
  const lastUsedAt = isoDate(at)
  if (unique.length > 0) {
    // Ordre trié : deux transactions verrouillent les lignes du registre dans le même ordre.
    await db
      .insert(tags)
      .values([...unique].sort().map((name) => ({ name, lastUsedAt })))
      .onConflictDoUpdate({ target: tags.name, set: { lastUsedAt } })
  }
  await db.delete(contextTags).where(eq(contextTags.contextId, contextId))
  if (unique.length > 0) {
    await db
      .insert(contextTags)
      .values(unique.map((tagName, position) => ({ contextId, tagName, position })))
  }
}

/** Colonnes de métadonnées d'un contexte, prêtes pour un insert ou un update. */
export function metadataColumns(metadata: ContextMetadata) {
  return {
    slug: metadata.slug,
    title: metadata.title,
    titleSortKey: titleSortKey(metadata.title),
    description: metadata.description,
    collectionId: metadata.collectionId,
    ...scopeColumns(metadata.scope),
    exposeAsPrompt: metadata.exposeAsPrompt,
  }
}

/** Colonnes des métadonnées PUBLIÉES, écrites à la publication seulement (voir schema.ts). */
export function publishedMetadataColumns(metadata: ContextMetadata) {
  const scope = scopeColumns(metadata.scope)
  return {
    publishedTitle: metadata.title,
    publishedDescription: metadata.description,
    publishedCollectionId: metadata.collectionId,
    publishedScopeKind: scope.scopeKind,
    publishedScopeValue: scope.scopeValue,
    publishedTags: JSON.stringify([...metadata.tags]),
    publishedExposeAsPrompt: metadata.exposeAsPrompt,
  }
}

/** Tags publiés (colonne JSON) ; une valeur illisible donne une liste vide. */
export function parsePublishedTags(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : []
  } catch {
    return []
  }
}

/**
 * Réécrit les tags PUBLIÉS des contextes publiés (taxonomie : renommage, fusion, suppression).
 * `rewrite` reçoit les tags d'un contexte et renvoie les nouveaux. Renvoie les contextes modifiés.
 */
export async function rewritePublishedTags(
  db: Db,
  rewrite: (tags: readonly string[], contextId: string) => readonly string[],
): Promise<string[]> {
  const changed: string[] = []
  const rows = await db
    .select({ id: contexts.id, tags: contexts.publishedTags })
    .from(contexts)
    .where(isNotNull(contexts.publishedVersion))
  for (const row of rows) {
    const current = parsePublishedTags(row.tags)
    const next = rewrite(current, row.id)
    if (next.length === current.length && next.every((tag, index) => tag === current[index]))
      continue
    await db
      .update(contexts)
      .set({ publishedTags: JSON.stringify([...new Set(next)]) })
      .where(eq(contexts.id, row.id))
    changed.push(row.id)
  }
  return changed
}

/**
 * Verrouille TOUS les contextes (`FOR UPDATE`, dans l'ordre des identifiants) jusqu'à la fin de la
 * transaction : une écriture de taxonomie, qui réécrit les tags de plusieurs contextes, ne se
 * mélange pas avec une écriture de contexte concurrente. Toujours avant de toucher au registre des
 * tags (même ordre de verrouillage que `saveDraft` / `publish` : contexte, puis tags).
 */
export async function lockAllContexts(tx: Db): Promise<void> {
  await tx.select({ id: contexts.id }).from(contexts).orderBy(asc(contexts.id)).for('update')
}

/** Portées appliquées aux métadonnées publiées : ce que voient les sessions MCP. */
export function publishedVisibleTo(viewer: Viewer): SQL {
  const scoped = visibleIn(
    { kind: contexts.publishedScopeKind, value: contexts.publishedScopeValue },
    viewer,
  )
  if (viewer.repoAccess.kind === 'unrestricted') return scoped
  const repo = repoVisibleIn(contexts.publishedScopeValue, contexts.authorId, viewer)
  return sql`(${scoped} and (${contexts.publishedScopeKind} is distinct from 'project' or ${repo}))`
}

async function contentOf(db: Db, contextId: string, number: number | null): Promise<string | null> {
  if (number === null) return null
  const [row] = await db
    .select({ content: contextVersions.content })
    .from(contextVersions)
    .where(and(eq(contextVersions.contextId, contextId), eq(contextVersions.number, number)))
  return row?.content ?? null
}

/** Recalcule l'entrée plein texte d'un contexte à partir de l'état en base. */
export async function reindex(db: Db, index: ContextSearchIndex, contextId: string): Promise<void> {
  const [row] = await db.select().from(contexts).where(eq(contexts.id, contextId))
  if (!row) return
  const publishedContent = await contentOf(db, contextId, row.publishedVersion)
  const [draft] = await db
    .select({ content: contextDrafts.content })
    .from(contextDrafts)
    .where(eq(contextDrafts.contextId, contextId))
  const draftContent = draft?.content ?? null
  const currentTags = (await tagsByContext(db, [contextId])).get(contextId) ?? []
  const currentText = [
    row.title,
    row.description,
    row.slug,
    ...currentTags,
    publishedContent ?? '',
    draftContent ?? '',
  ].join('\n')
  const publishedText =
    row.publishedVersion === null
      ? null
      : [
          row.publishedTitle ?? '',
          row.publishedDescription ?? '',
          row.slug,
          ...parsePublishedTags(row.publishedTags),
          publishedContent ?? '',
        ].join('\n')
  await index.upsert(db, { contextId, currentText, publishedText })
}

/** Reconstruit tout l'index (après une migration qui l'a recréé vide). */
export async function reindexAll(db: Db, index: ContextSearchIndex): Promise<void> {
  for (const { id } of await db.select({ id: contexts.id }).from(contexts)) {
    await reindex(db, index, id)
  }
}
