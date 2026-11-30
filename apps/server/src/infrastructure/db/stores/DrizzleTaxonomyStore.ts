import { and, asc, count, eq, inArray, max, sql } from 'drizzle-orm'

import { slugify } from '@context-hub/domain/context/slug.ts'
import { applyTagMerge } from '@context-hub/domain/taxonomy/tags.ts'
import type { Collection, Tag } from '@context-hub/domain/taxonomy/types.ts'
import { UNCATEGORIZED_COLLECTION_ID } from '@context-hub/domain/taxonomy/types.ts'

import type {
  CollectionInput,
  CollectionRemoval,
  TagAssignment,
  TagReplacement,
  TaxonomyStore,
} from '../../../application/ports/TaxonomyStore.ts'
import type { Viewer } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { collections, contexts, contextTags, tags } from '../schema.ts'
import type { ContextSearchIndex } from '../search/ContextSearchIndex.ts'
import { ADVISORY_LOCKS, lockForTransaction } from '../transactions.ts'
import {
  lockAllContexts,
  reindex,
  rewritePublishedTags,
  tagsByContext,
  visibleTo,
  writeTags,
} from './contextRecords.ts'

/** Nombre de contextes publiés, en SQL standard (`sum` renvoie un `bigint`, lu comme une chaîne). */
const publishedCount =
  sql<number>`sum(case when ${contexts.status} = 'published' then 1 else 0 end)`.mapWith(Number)

type CollectionRow = typeof collections.$inferSelect

function toCollection(
  row: CollectionRow,
  counts: ReadonlyMap<string, { contextCount: number; publishedCount: number }>,
): Collection {
  const { contextCount, publishedCount: published } = counts.get(row.id) ?? {
    contextCount: 0,
    publishedCount: 0,
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    contextCount,
    publishedCount: published,
    ...(row.system ? { system: true as const } : {}),
  }
}

/** Contextes portant au moins un des tags `names`. */
async function carriersOf(db: Db, names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return []
  const rows = await db
    .selectDistinct({ contextId: contextTags.contextId })
    .from(contextTags)
    .where(inArray(contextTags.tagName, [...names]))
  return rows.map((row) => row.contextId)
}

async function touchTag(db: Db, name: string, at: Date): Promise<void> {
  const lastUsedAt = isoDate(at)
  await db
    .insert(tags)
    .values({ name, lastUsedAt })
    .onConflictDoUpdate({ target: tags.name, set: { lastUsedAt } })
}

/**
 * Verrous d'une écriture de taxonomie : le verrou consultatif `taxonomy` (registre des tags et
 * collections), puis tous les contextes, dont les tags sont réécrits.
 */
async function lockTaxonomy(tx: Db): Promise<void> {
  await lockForTransaction(tx, ADVISORY_LOCKS.taxonomy)
  await lockAllContexts(tx)
}

/** Taxonomie sur Postgres (Drizzle). Chaque mutation réindexe les contextes touchés (tags indexés). */
export class DrizzleTaxonomyStore implements TaxonomyStore {
  constructor(
    private readonly db: Db,
    private readonly searchIndex: ContextSearchIndex,
  ) {}

  async listTags(viewer: Viewer): Promise<readonly Tag[]> {
    const counts = await this.db
      .select({ name: contextTags.tagName, contextCount: count(), publishedCount })
      .from(contextTags)
      .innerJoin(contexts, eq(contexts.id, contextTags.contextId))
      .where(visibleTo(viewer))
      .groupBy(contextTags.tagName)
    const byName = new Map(counts.map((row) => [row.name, row]))
    const rows = await this.db.select().from(tags).orderBy(asc(tags.name))
    return rows.map((row) => ({
      name: row.name,
      lastUsedAt: row.lastUsedAt,
      contextCount: byName.get(row.name)?.contextCount ?? 0,
      publishedCount: byName.get(row.name)?.publishedCount ?? 0,
    }))
  }

  async unknownTags(names: readonly string[]): Promise<readonly string[]> {
    if (names.length === 0) return []
    const rows = await this.db
      .select({ name: tags.name })
      .from(tags)
      .where(inArray(tags.name, [...names]))
    const known = new Set(rows.map((row) => row.name))
    return names.filter((name) => !known.has(name))
  }

  async tagAssignments(): Promise<readonly TagAssignment[]> {
    const rows = await this.db.select({ id: contexts.id, status: contexts.status }).from(contexts)
    const tagLists = await tagsByContext(
      this.db,
      rows.map((row) => row.id),
    )
    return rows.map((row) => ({ status: row.status, tags: tagLists.get(row.id) ?? [] }))
  }

  async replaceTags({ sources, target, at }: TagReplacement): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockTaxonomy(tx)
      const removed = sources.filter((source) => source !== target)
      await touchTag(tx, target, at)
      const affected = await carriersOf(tx, removed)
      const tagLists = await tagsByContext(tx, affected)
      for (const contextId of affected) {
        const merged = applyTagMerge(tagLists.get(contextId) ?? [], sources, target)
        await writeTags(tx, contextId, merged, at)
      }
      // Les tags publiés suivent la taxonomie (renommer ne crée pas de version : SPEC §5.4).
      const published = await rewritePublishedTags(tx, (current) =>
        current.some((tag) => removed.includes(tag))
          ? applyTagMerge(current, sources, target)
          : current,
      )
      if (removed.length > 0) await tx.delete(tags).where(inArray(tags.name, removed))
      for (const contextId of new Set([...affected, ...published]))
        await reindex(tx, this.searchIndex, contextId)
    })
  }

  async deleteTags(names: readonly string[]): Promise<void> {
    if (names.length === 0) return
    await this.db.transaction(async (tx) => {
      await lockTaxonomy(tx)
      const affected = await carriersOf(tx, names)
      await tx.delete(contextTags).where(inArray(contextTags.tagName, [...names]))
      const published = await rewritePublishedTags(tx, (current) =>
        current.filter((tag) => !names.includes(tag)),
      )
      await tx.delete(tags).where(inArray(tags.name, [...names]))
      for (const contextId of new Set([...affected, ...published]))
        await reindex(tx, this.searchIndex, contextId)
    })
  }

  async listCollections(viewer: Viewer): Promise<readonly Collection[]> {
    const counts = await this.db
      .select({ id: contexts.collectionId, contextCount: count(), publishedCount })
      .from(contexts)
      .where(visibleTo(viewer))
      .groupBy(contexts.collectionId)
    // null = « Sans collection » : compté avec la collection système.
    const byId = new Map<string, { contextCount: number; publishedCount: number }>()
    for (const row of counts) {
      const id = row.id ?? UNCATEGORIZED_COLLECTION_ID
      const sum = byId.get(id) ?? { contextCount: 0, publishedCount: 0 }
      byId.set(id, {
        contextCount: sum.contextCount + row.contextCount,
        publishedCount: sum.publishedCount + row.publishedCount,
      })
    }
    const rows = await this.db
      .select()
      .from(collections)
      .orderBy(asc(collections.system), asc(collections.position))
    return rows.map((row) => toCollection(row, byId))
  }

  createCollection({ name, description }: CollectionInput): Promise<Collection> {
    return this.db.transaction(async (tx) => {
      await lockForTransaction(tx, ADVISORY_LOCKS.taxonomy)
      const base = slugify(name) || 'collection'
      let id = base
      for (let n = 2; await this.collectionExists(tx, id); n += 1) id = `${base}-${n}`
      const [last] = await tx.select({ position: max(collections.position) }).from(collections)
      const row = {
        id,
        name: name.trim(),
        description: description.trim(),
        system: false,
        position: (last?.position ?? 0) + 1,
      }
      await tx.insert(collections).values(row)
      return toCollection(row, new Map())
    })
  }

  async updateCollection(id: string, { name, description }: CollectionInput): Promise<boolean> {
    const updated = await this.db
      .update(collections)
      .set({ name: name.trim(), description: description.trim() })
      .where(and(eq(collections.id, id), eq(collections.system, false)))
      .returning({ id: collections.id })
    return updated.length > 0
  }

  async deleteCollection({ deletedId, targetId, tagToAdd, at }: CollectionRemoval): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockTaxonomy(tx)
      const moved = (
        await tx
          .select({ id: contexts.id })
          .from(contexts)
          .where(eq(contexts.collectionId, deletedId))
      ).map((row) => row.id)
      const movedPublished = (
        await tx
          .select({ id: contexts.id })
          .from(contexts)
          .where(eq(contexts.publishedCollectionId, deletedId))
      ).map((row) => row.id)
      await tx
        .update(contexts)
        .set({ collectionId: targetId })
        .where(eq(contexts.collectionId, deletedId))
      await tx
        .update(contexts)
        .set({ publishedCollectionId: targetId })
        .where(eq(contexts.publishedCollectionId, deletedId))
      if (tagToAdd !== null) {
        await rewritePublishedTags(tx, (current, contextId) =>
          movedPublished.includes(contextId) && !current.includes(tagToAdd)
            ? [...current, tagToAdd]
            : current,
        )
        await touchTag(tx, tagToAdd, at)
        const tagLists = await tagsByContext(tx, moved)
        for (const contextId of moved) {
          const current = tagLists.get(contextId) ?? []
          if (!current.includes(tagToAdd))
            await writeTags(tx, contextId, [...current, tagToAdd], at)
        }
      }
      await tx.delete(collections).where(eq(collections.id, deletedId))
      for (const contextId of new Set([...moved, ...movedPublished]))
        await reindex(tx, this.searchIndex, contextId)
    })
  }

  private async collectionExists(db: Db, id: string): Promise<boolean> {
    const rows = await db
      .select({ id: collections.id })
      .from(collections)
      .where(eq(collections.id, id))
    return rows.length > 0
  }
}
