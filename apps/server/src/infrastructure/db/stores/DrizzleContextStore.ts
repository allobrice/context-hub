import { and, asc, count, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm'

import {
  CONTEXT_STATUSES,
  SCOPE_KINDS,
  toContextId,
  type ContextId,
  type ContextStatus,
  type ScopeKind,
} from '@mnemo/domain/context/types.ts'
import {
  pageWindow,
  queryTerms,
  toPage,
  type LibraryCriteria,
  statusesFor,
  type LibrarySort,
  type StatusCounts,
} from '@mnemo/domain/library/criteria.ts'
import type { DraftSource } from '@mnemo/domain/context/drafts.ts'
import { ContextNotFoundError, VersionConflictError } from '@mnemo/domain/shared/errors.ts'
import { UNCATEGORIZED_COLLECTION_ID } from '@mnemo/domain/taxonomy/types.ts'

import type { Clock } from '../../../application/ports/Clock.ts'
import type {
  ContextDetail,
  ContextSearchResult,
  ContextStore,
  CreateContextCommand,
  PublishedDetail,
  PublishedSearch,
  PublishedSummary,
  PublishWrite,
  RestoreDraftWrite,
  RevisionWrite,
  SaveDraftWrite,
  StatusWrite,
} from '../../../application/ports/ContextStore.ts'
import type { UserId, Viewer } from '../../../application/viewer.ts'
import type { Db } from '../connection.ts'
import { isoDate } from '../dates.ts'
import { collections, contextDrafts, contexts, contextTags, contextVersions } from '../schema.ts'
import type { ContextSearchIndex } from '../search/ContextSearchIndex.ts'
import {
  history,
  hydrate,
  metadataColumns,
  parsePublishedTags,
  publishedMetadataColumns,
  publishedVisibleTo,
  reindex,
  versionOf,
  visibleTo,
  writeTags,
} from './contextRecords.ts'
import { scopeOf } from './scopeRecords.ts'

function orderOf(sort: LibrarySort): SQL[] {
  switch (sort) {
    case 'updated-desc':
      return [desc(contexts.updatedAt), asc(contexts.id)]
    case 'updated-asc':
      return [asc(contexts.updatedAt), asc(contexts.id)]
    case 'title-asc':
      return [asc(contexts.titleSortKey), asc(contexts.id)]
    case 'title-desc':
      return [desc(contexts.titleSortKey), asc(contexts.id)]
  }
}

/** Filtres de la Bibliothèque, hors recherche plein texte. */
function filterConditions(criteria: LibraryCriteria): SQL[] {
  const conditions: SQL[] = []
  if (criteria.status !== 'all')
    conditions.push(inArray(contexts.status, [...statusesFor(criteria.status)]))
  if (criteria.scope !== null) conditions.push(eq(contexts.scopeKind, criteria.scope))
  if (criteria.collectionId === UNCATEGORIZED_COLLECTION_ID)
    conditions.push(isNull(contexts.collectionId))
  else if (criteria.collectionId !== null)
    conditions.push(eq(contexts.collectionId, criteria.collectionId))
  // ET : chaque tag demandé doit être porté par le contexte.
  for (const tag of criteria.tags) {
    conditions.push(
      sql`exists (select 1 from ${contextTags} where ${contextTags.contextId} = ${contexts.id} and ${contextTags.tagName} = ${tag})`,
    )
  }
  return conditions
}

interface PublishedRow extends PublishedSummary {
  readonly tags: readonly string[]
}

/**
 * Contextes publiés, avec leurs métadonnées PUBLIÉES (colonnes `published_*`) et le numéro et
 * l'estimation de leur version publiée. La portée appliquée est la portée publiée.
 */
async function publishedRows(
  db: Db,
  viewer: Viewer,
  where: SQL | undefined,
): Promise<PublishedRow[]> {
  const rows = await db
    .select({
      id: contexts.id,
      slug: contexts.slug,
      title: contexts.publishedTitle,
      description: contexts.publishedDescription,
      scopeKind: contexts.publishedScopeKind,
      scopeValue: contexts.publishedScopeValue,
      tags: contexts.publishedTags,
      exposeAsPrompt: contexts.publishedExposeAsPrompt,
      version: contextVersions.number,
      tokenEstimate: contextVersions.tokenEstimate,
    })
    .from(contexts)
    .innerJoin(
      contextVersions,
      and(
        eq(contextVersions.contextId, contexts.id),
        eq(contextVersions.number, contexts.publishedVersion),
      ),
    )
    .where(and(eq(contexts.status, 'published'), publishedVisibleTo(viewer), where))
    .orderBy(asc(contexts.slug))
  return rows.flatMap((row) =>
    row.scopeKind === null || row.scopeValue === null
      ? []
      : [
          {
            id: toContextId(row.id),
            slug: row.slug,
            title: row.title ?? '',
            description: row.description ?? '',
            scope: scopeOf(row.scopeKind, row.scopeValue),
            version: row.version,
            tokenEstimate: row.tokenEstimate,
            tags: parsePublishedTags(row.tags),
            exposeAsPrompt: row.exposeAsPrompt,
          },
        ],
  )
}

function toSummary(row: PublishedRow): PublishedSummary {
  const { id, slug, title, description, scope, version, tokenEstimate, exposeAsPrompt } = row
  return { id, slug, title, description, scope, version, tokenEstimate, exposeAsPrompt }
}

/** Le contexte appartient-il au repo du projet appelant ? */
function isProjectOf(repo: string | null, summary: PublishedSummary): boolean {
  return repo !== null && summary.scope.kind === 'project' && summary.scope.repo === repo
}

function draftColumns(
  contextId: string,
  draft: RevisionWrite,
  baseVersion: number | null,
  at: Date,
) {
  return {
    contextId,
    baseVersion,
    number: draft.number,
    content: draft.content,
    note: draft.note,
    authorId: draft.authorId,
    updatedAt: isoDate(at),
    tokenEstimate: draft.tokenEstimate,
  }
}

/** Brouillons visibles, non archivés, tenus par l'utilisateur (auteur du brouillon en cours). */
function myDrafts(viewer: Viewer): SQL | undefined {
  return and(
    visibleTo(viewer),
    ne(contexts.status, 'archived'),
    eq(contextDrafts.authorId, viewer.userId),
  )
}

/**
 * Contextes sur Postgres (Drizzle). La pertinence plein texte n'est pas utilisée pour trier la
 * Bibliothèque. Les écritures qui vérifient un état (concurrence optimiste) verrouillent d'abord la
 * ligne du contexte (`FOR UPDATE`) : deux écritures concurrentes du même contexte se sérialisent.
 */
export class DrizzleContextStore implements ContextStore {
  constructor(
    private readonly db: Db,
    private readonly searchIndex: ContextSearchIndex,
    private readonly clock: Clock,
  ) {}

  async search(viewer: Viewer, criteria: LibraryCriteria): Promise<ContextSearchResult> {
    const totals = await this.statusCounts(viewer)
    const conditions = [visibleTo(viewer), ...filterConditions(criteria)]
    if (queryTerms(criteria.query).length > 0) {
      const ids = await this.searchIndex.match(this.db, criteria.query, 'library')
      if (ids.length === 0) return { page: toPage([], 0, pageWindow(0, 1)), totals }
      conditions.push(inArray(contexts.id, ids))
    }
    const where = and(...conditions)
    const [counted] = await this.db.select({ total: count() }).from(contexts).where(where)
    const total = counted?.total ?? 0
    const window = pageWindow(total, criteria.page)
    const rows = await this.db
      .select()
      .from(contexts)
      .where(where)
      .orderBy(...orderOf(criteria.sort))
      .limit(window.pageSize)
      .offset(window.offset)
    return { page: toPage(await hydrate(this.db, rows, this.clock.now()), total, window), totals }
  }

  async find(viewer: Viewer, reference: string): Promise<ContextDetail | null> {
    const [row] = await this.db
      .select()
      .from(contexts)
      .where(and(visibleTo(viewer), or(eq(contexts.id, reference), eq(contexts.slug, reference))))
    if (!row) return null
    const [context] = await hydrate(this.db, [row], this.clock.now())
    if (!context) return null
    const [collection] =
      row.collectionId === null
        ? []
        : await this.db
            .select({ name: collections.name })
            .from(collections)
            .where(eq(collections.id, row.collectionId))
    return {
      context,
      history: await history(this.db, row.id),
      collectionName: collection?.name ?? null,
    }
  }

  async isSlugTaken(slug: string, exceptId: ContextId | null): Promise<boolean> {
    const bySlug = eq(contexts.slug, slug)
    const where = exceptId === null ? bySlug : and(bySlug, ne(contexts.id, exceptId))
    const rows = await this.db.select({ id: contexts.id }).from(contexts).where(where).limit(1)
    return rows.length > 0
  }

  async countByScope(viewer: Viewer): Promise<Readonly<Record<ScopeKind, number>>> {
    const rows = await this.db
      .select({ kind: contexts.scopeKind, total: count() })
      .from(contexts)
      .where(and(visibleTo(viewer), ne(contexts.status, 'archived')))
      .groupBy(contexts.scopeKind)
    const counts: Record<ScopeKind, number> = { personal: 0, project: 0, team: 0 }
    for (const kind of SCOPE_KINDS) counts[kind] = rows.find((row) => row.kind === kind)?.total ?? 0
    return counts
  }

  async countActive(viewer: Viewer): Promise<number> {
    const rows = await this.db
      .select({ total: count() })
      .from(contexts)
      .where(and(visibleTo(viewer), ne(contexts.status, 'archived')))
    return rows[0]?.total ?? 0
  }

  async draftsOf(viewer: Viewer): Promise<readonly DraftSource[]> {
    // Une seule requête, sans `hydrate` (tags, version publiée, lectures MCP, noms) : relue à chaque
    // événement `contexts` par l'accueil. Même ordre que `compareMyDrafts` (`contexts.updated_at`).
    const rows = await this.db
      .select({
        id: contexts.id,
        slug: contexts.slug,
        title: contexts.title,
        description: contexts.description,
        status: contexts.status,
        exposeAsPrompt: contexts.exposeAsPrompt,
        updatedAt: contexts.updatedAt,
        publishedNumber: contexts.publishedVersion,
        draftNumber: contextDrafts.number,
        draftContent: contextDrafts.content,
        draftNote: contextDrafts.note,
      })
      .from(contexts)
      .innerJoin(contextDrafts, eq(contextDrafts.contextId, contexts.id))
      .where(myDrafts(viewer))
      .orderBy(desc(contexts.updatedAt), asc(contexts.id))
    return rows.map((row) => ({
      id: toContextId(row.id),
      slug: row.slug,
      title: row.title,
      description: row.description,
      status: row.status,
      exposeAsPrompt: row.exposeAsPrompt,
      updatedAt: row.updatedAt,
      publishedVersion: row.publishedNumber === null ? null : { number: row.publishedNumber },
      draft: { number: row.draftNumber, content: row.draftContent, note: row.draftNote },
    }))
  }

  async countDraftsOf(viewer: Viewer): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(contexts)
      .innerJoin(contextDrafts, eq(contextDrafts.contextId, contexts.id))
      .where(myDrafts(viewer))
    return row?.total ?? 0
  }

  async isAuthor(id: ContextId, userId: UserId): Promise<boolean> {
    const rows = await this.db
      .select({ id: contexts.id })
      .from(contexts)
      .where(and(eq(contexts.id, id), eq(contexts.authorId, userId)))
    return rows.length > 0
  }

  async collectionExists(id: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: collections.id })
      .from(collections)
      .where(eq(collections.id, id))
    return rows.length > 0
  }

  async listPublished(viewer: Viewer): Promise<readonly PublishedSummary[]> {
    return (await publishedRows(this.db, viewer, undefined)).map(toSummary)
  }

  async findPublishedByIds(
    viewer: Viewer,
    ids: readonly string[],
  ): Promise<readonly PublishedSummary[]> {
    if (ids.length === 0) return []
    const rows = await publishedRows(this.db, viewer, inArray(contexts.id, [...new Set(ids)]))
    return rows.map(toSummary)
  }

  async findPublished(viewer: Viewer, slug: string): Promise<PublishedDetail | null> {
    const [row] = await publishedRows(this.db, viewer, eq(contexts.slug, slug))
    return row ? { summary: toSummary(row), history: await history(this.db, row.id) } : null
  }

  async searchPublished(
    viewer: Viewer,
    { query, tags, collectionId, repo, limit }: PublishedSearch,
  ): Promise<readonly PublishedSummary[]> {
    // Texte PUBLIÉ uniquement : ni contenu ni métadonnées de brouillon ne remontent.
    const ranked = await this.searchIndex.match(this.db, query, 'published')
    if (ranked.length === 0) return []
    const conditions: SQL[] = [inArray(contexts.id, ranked)]
    if (collectionId === UNCATEGORIZED_COLLECTION_ID)
      conditions.push(isNull(contexts.publishedCollectionId))
    else if (collectionId !== null)
      conditions.push(eq(contexts.publishedCollectionId, collectionId))
    // Filtre de pertinence (pas une frontière de sécurité) : hors des projets des autres repos.
    if (repo !== null)
      conditions.push(
        sql`not (${contexts.publishedScopeKind} = 'project' and ${contexts.publishedScopeValue} <> ${repo})`,
      )
    const rank = new Map(ranked.map((id, index) => [id, index]))
    const byRelevance = (a: PublishedSummary, b: PublishedSummary) =>
      Number(isProjectOf(repo, b)) - Number(isProjectOf(repo, a)) ||
      (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)
    return (await publishedRows(this.db, viewer, and(...conditions)))
      .filter((row) => tags.every((tag) => row.tags.includes(tag)))
      .map(toSummary)
      .sort(byRelevance)
      .slice(0, limit)
  }

  async create({ id, metadata, draft, at }: CreateContextCommand): Promise<void> {
    await this.db.transaction(async (tx) => {
      const now = isoDate(at)
      await tx.insert(contexts).values({
        id,
        ...metadataColumns(metadata),
        status: 'draft',
        publishedVersion: null,
        authorId: draft.authorId,
        createdAt: now,
        updatedAt: now,
      })
      await writeTags(tx, id, metadata.tags, at)
      await tx.insert(contextDrafts).values(draftColumns(id, draft, null, at))
      await reindex(tx, this.searchIndex, id)
    })
  }

  async saveDraft({
    id,
    expectedPublishedVersion,
    metadata,
    draft,
    at,
  }: SaveDraftWrite): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertPublishedVersion(tx, id, expectedPublishedVersion)
      await tx
        .update(contexts)
        .set({ ...metadataColumns(metadata), updatedAt: isoDate(at) })
        .where(eq(contexts.id, id))
      await writeTags(tx, id, metadata.tags, at)
      const values = draftColumns(id, draft, expectedPublishedVersion, at)
      await tx
        .insert(contextDrafts)
        .values(values)
        .onConflictDoUpdate({ target: contextDrafts.contextId, set: values })
      await reindex(tx, this.searchIndex, id)
    })
  }

  async publish({
    id,
    expectedPublishedVersion,
    metadata,
    version,
    falsePositives,
    expectedDraftUpdatedAt,
    at,
  }: PublishWrite): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertPublishedVersion(tx, id, expectedPublishedVersion)
      await this.assertDraftUnchanged(tx, id, expectedDraftUpdatedAt)
      const now = isoDate(at)
      await tx.insert(contextVersions).values({
        contextId: id,
        number: version.number,
        content: version.content,
        note: version.note,
        authorId: version.authorId,
        createdAt: now,
        tokenEstimate: version.tokenEstimate,
        falsePositives: JSON.stringify(falsePositives),
      })
      await tx
        .update(contexts)
        .set({
          ...metadataColumns(metadata),
          ...publishedMetadataColumns(metadata),
          status: 'published',
          publishedVersion: version.number,
          updatedAt: now,
        })
        .where(eq(contexts.id, id))
      await tx.delete(contextDrafts).where(eq(contextDrafts.contextId, id))
      await writeTags(tx, id, metadata.tags, at)
      await reindex(tx, this.searchIndex, id)
    })
  }

  async restoreDraft({ id, draft, at }: RestoreDraftWrite): Promise<void> {
    await this.db.transaction(async (tx) => {
      const published = await this.lockedPublishedVersionOf(tx, id)
      const values = draftColumns(id, draft, published, at)
      await tx
        .insert(contextDrafts)
        .values(values)
        .onConflictDoUpdate({ target: contextDrafts.contextId, set: values })
      await reindex(tx, this.searchIndex, id)
    })
  }

  async setStatus({ id, status, at }: StatusWrite): Promise<void> {
    const updated = await this.db
      .update(contexts)
      .set({ status, updatedAt: isoDate(at) })
      .where(eq(contexts.id, id))
      .returning({ id: contexts.id })
    if (updated.length === 0) throw new ContextNotFoundError(id)
  }

  private async statusCounts(viewer: Viewer): Promise<StatusCounts> {
    const rows = await this.db
      .select({ status: contexts.status, total: count() })
      .from(contexts)
      .where(visibleTo(viewer))
      .groupBy(contexts.status)
    const counts: Record<ContextStatus, number> = { published: 0, draft: 0, archived: 0 }
    for (const status of CONTEXT_STATUSES) {
      counts[status] = rows.find((row) => row.status === status)?.total ?? 0
    }
    return { ...counts, total: counts.published + counts.draft + counts.archived }
  }

  /**
   * Version publiée du contexte, ligne VERROUILLÉE jusqu'à la fin de la transaction `tx` : une autre
   * écriture du même contexte attend, puis relit l'état écrit par celle-ci.
   * @throws ContextNotFoundError
   */
  private async lockedPublishedVersionOf(tx: Db, id: string): Promise<number | null> {
    const [row] = await tx
      .select({ publishedVersion: contexts.publishedVersion })
      .from(contexts)
      .where(eq(contexts.id, id))
      .for('update')
    if (!row) throw new ContextNotFoundError(id)
    return row.publishedVersion
  }

  /**
   * Le brouillon publié est celui qui a été relu et scanné : un brouillon enregistré entre-temps
   * serait sinon écrasé (et publié sans avoir été scanné). Appelé après `assertPublishedVersion`,
   * qui a verrouillé le contexte.
   * @throws VersionConflictError
   */
  private async assertDraftUnchanged(tx: Db, id: string, expectedUpdatedAt: string): Promise<void> {
    const [draft] = await tx
      .select({ updatedAt: contextDrafts.updatedAt })
      .from(contextDrafts)
      .where(eq(contextDrafts.contextId, id))
    if (draft?.updatedAt === expectedUpdatedAt) return
    const current = await this.lockedPublishedVersionOf(tx, id)
    const latest = current === null ? null : await versionOf(tx, id, current)
    throw new VersionConflictError(current ?? 0, current ?? 0, latest ?? undefined)
  }

  /**
   * Concurrence optimiste : vérifiée dans la transaction de l'écriture, sous verrou de ligne.
   * @throws VersionConflictError avec la version publiée entre-temps.
   */
  private async assertPublishedVersion(tx: Db, id: string, expected: number | null): Promise<void> {
    const current = await this.lockedPublishedVersionOf(tx, id)
    if (current === expected) return
    const latest = current === null ? null : await versionOf(tx, id, current)
    throw new VersionConflictError(expected ?? 0, current ?? 0, latest ?? undefined)
  }
}
