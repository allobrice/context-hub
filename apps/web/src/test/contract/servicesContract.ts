/**
 * Suite de contrat UNIQUE des adapters de données : les mêmes scénarios tournent contre l'adapter
 * in-memory (`inMemory.contract.test.ts`) et contre l'adapter HTTP branché sur un vrai serveur
 * (`http.contract.test.ts`). Elle ne vérifie que le comportement observable par l'UI : ni les
 * identifiants générés ni les dates, qui diffèrent légitimement d'un adapter à l'autre.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ContextDraftInput } from '@mnemo/domain/context/editing.ts'
import { NUXT4_CONTEXT_ID } from '@mnemo/domain/fixtures/contexts.ts'
import {
  AUDIT_BATCH_ID,
  AUTH_BATCH_ID,
  LCP_PROMPT,
  OFFLINE_BATCH_ID,
} from '@mnemo/domain/fixtures/missions.ts'
import { MIGRATION_AUTH_ID } from '@mnemo/domain/fixtures/workspaces.ts'
import {
  MissionBatchNotFoundError,
  MissionConflictError,
  MissionNotFoundError,
  MissionRuleError,
  MissionTransitionError,
} from '@mnemo/domain/missions/errors.ts'
import {
  ContextNotFoundError,
  DraftRejectedError,
  TaxonomyRuleError,
  VersionConflictError,
  WorkspaceClosedError,
  WorkspaceNotFoundError,
  WorkspaceRuleError,
} from '@mnemo/domain/shared/errors.ts'
import { DEFAULT_LIBRARY_CRITERIA, type LibraryCriteria } from '@mnemo/domain/library/criteria.ts'
import { UNCATEGORIZED_COLLECTION_ID } from '@mnemo/domain/taxonomy/types.ts'

import type { SaveDraftCommand } from '../../application/ports/ContextRepository.ts'
import type { CreateMissionCommand } from '../../application/ports/MissionRepository.ts'
import { validateMissions } from '../../application/missions/validateMissions.ts'
import type { AppServices } from '../../application/services.ts'

/**
 * Ce que fait une session Claude Code (plugin) sur une mission, hors du port de l'UI : de quoi
 * vérifier ce que l'UI en observe (attente, déblocage).
 */
export interface MissionSessions {
  /** Prend la mission (par son slug) ; renvoie le jeton de réservation. */
  take(slug: string): Promise<string>
  /** Termine la mission tenue avec ce jeton. */
  complete(slug: string, token: string): Promise<void>
}

export interface ContractHarness {
  readonly services: AppServices
  readonly sessions: MissionSessions
  readonly dispose: () => Promise<void>
}

const NUXT4_SLUG = 'nuxt/conventions-nuxt-4'

const DRAFT: ContextDraftInput = {
  title: 'Contrat des adapters',
  slug: 'tests/contrat-des-adapters',
  description: 'Créé par la suite de contrat',
  collectionId: null,
  tags: ['testing'],
  scope: { kind: 'team', team: 'allovoisins' },
  content: '# Contrat\n\nUn contenu propre.',
  versionNote: 'Version initiale',
}

function criteria(overrides: Partial<LibraryCriteria> = {}): LibraryCriteria {
  return { ...DEFAULT_LIBRARY_CRITERIA, ...overrides }
}

function command(overrides: Partial<SaveDraftCommand> = {}): SaveDraftCommand {
  return { id: null, baseVersion: null, draft: DRAFT, falsePositives: [], ...overrides }
}

const CONTRACT_BATCH = 'contrat-lot'

/** Mission créée par un humain dans le lot de la suite (prête directement). */
function newMission(
  title: string,
  overrides: Partial<CreateMissionCommand> = {},
): CreateMissionCommand {
  return {
    title,
    summary: 'Créée par la suite de contrat',
    prompt: LCP_PROMPT,
    priority: 'P3',
    tags: ['testing'],
    scope: { kind: 'team', team: 'allovoisins' },
    origin: { label: 'Contrat des adapters', batchId: CONTRACT_BATCH },
    codeRef: { repo: 'allovoisins/front', commit: 'a41c9e2', files: [] },
    linkedContextIds: [],
    dependsOn: [],
    workspace: null,
    ...overrides,
  }
}

export function describeServicesContract(
  name: string,
  createHarness: () => Promise<ContractHarness>,
  { timeout = 5_000 }: { timeout?: number } = {},
): void {
  describe(`contrat des adapters : ${name}`, { timeout }, () => {
    let harness: ContractHarness
    let services: AppServices
    let sessions: MissionSessions

    beforeEach(async () => {
      harness = await createHarness()
      services = harness.services
      sessions = harness.sessions
    }, timeout)

    afterEach(() => harness.dispose())

    describe('contextes', () => {
      it('search : compteurs d’en-tête (42 · 31 · 8 · 3) et première page de 25', async () => {
        const { page, totals } = await services.contexts.search(criteria())
        expect(totals).toEqual({ total: 42, published: 31, draft: 8, archived: 3 })
        expect(page).toMatchObject({ total: 39, page: 1, pageCount: 2, from: 1, to: 25 })
        expect(page.items).toHaveLength(25)
      })

      it('search : archivés masqués par défaut, « archived » et « all » les rendent', async () => {
        const byDefault = await services.contexts.search(criteria())
        expect(byDefault.page.total).toBe(39)
        const archived = await services.contexts.search(criteria({ status: 'archived' }))
        expect(archived.page.total).toBe(3)
        expect(archived.page.items.every((c) => c.status === 'archived')).toBe(true)
        const all = await services.contexts.search(criteria({ status: 'all' }))
        expect(all.page.total).toBe(42)
        expect(all.totals).toEqual(byDefault.totals)
      })

      it('search : filtres de statut et de tag, recherche plein texte', async () => {
        const drafts = await services.contexts.search(criteria({ status: 'draft' }))
        expect(drafts.page.total).toBe(8)
        const nuxt = await services.contexts.search(criteria({ tags: ['nuxt'] }))
        expect(nuxt.page.items.every((c) => c.tags.includes('nuxt'))).toBe(true)
        const found = await services.contexts.search(criteria({ query: 'nuxt' }))
        expect(found.page.items.map((c) => c.slug)).toContain(NUXT4_SLUG)
      })

      it('get : par identifiant ou par slug, avec historique et collection', async () => {
        const byId = await services.contexts.get(NUXT4_CONTEXT_ID)
        const bySlug = await services.contexts.get(NUXT4_SLUG)
        expect(bySlug.context.id).toBe(byId.context.id)
        expect(byId.collectionName).toBe('Nuxt')
        expect(byId.context.publishedVersion?.number).toBe(4)
        expect(byId.context.draft?.number).toBe(5)
        const numbers = byId.history.map((version) => version.number)
        expect(numbers).toEqual([...numbers].sort((a, b) => b - a))
      })

      it('get : une référence inconnue lève ContextNotFoundError', async () => {
        await expect(services.contexts.get('inconnu/nulle-part')).rejects.toBeInstanceOf(
          ContextNotFoundError,
        )
      })

      it('saveDraft puis publish : nouveau contexte publié en v1', async () => {
        const saved = await services.contexts.saveDraft(command())
        expect(saved.context).toMatchObject({ slug: DRAFT.slug, status: 'draft', author: 'Brice' })
        expect(saved.context.draft?.number).toBe(1)
        const published = await services.contexts.publish(command({ id: saved.context.id }))
        expect(published.context).toMatchObject({ status: 'published', draft: null })
        expect(published.context.publishedVersion).toMatchObject({
          number: 1,
          note: 'Version initiale',
        })
        expect(published.history).toHaveLength(1)
      })

      it('publish : un secret dans le contenu est refusé (secret-detected)', async () => {
        const publish = services.contexts.publish(
          command({
            draft: { ...DRAFT, content: '# Config\n\nNUXT_API_KEY=sk_live_51HxDEMOonly3kQ' },
          }),
        )
        await expect(publish).rejects.toBeInstanceOf(DraftRejectedError)
        await expect(publish).rejects.toMatchObject({ reasons: ['secret-detected'] })
      })

      it('saveDraft : un slug déjà pris est refusé (slug-taken)', async () => {
        const save = services.contexts.saveDraft(command({ draft: { ...DRAFT, slug: NUXT4_SLUG } }))
        await expect(save).rejects.toMatchObject({ reasons: ['slug-taken'] })
      })

      it('saveDraft : une base périmée lève VersionConflictError avec la version publiée', async () => {
        const current = await services.contexts.get(NUXT4_CONTEXT_ID)
        const save = services.contexts.saveDraft(
          command({ id: NUXT4_CONTEXT_ID, baseVersion: 3, draft: { ...DRAFT, slug: NUXT4_SLUG } }),
        )
        await expect(save).rejects.toBeInstanceOf(VersionConflictError)
        await expect(save).rejects.toMatchObject({
          baseVersion: 3,
          latestVersion: 4,
          latest: { number: 4, content: current.context.publishedVersion?.content },
        })
      })

      it('archive puis unarchive', async () => {
        expect((await services.contexts.archive(NUXT4_CONTEXT_ID)).context.status).toBe('archived')
        expect((await services.contexts.unarchive(NUXT4_CONTEXT_ID)).context.status).toBe(
          'published',
        )
      })

      it('restoreVersion : copie la v1 dans le brouillon sans publier ; version inconnue refusée', async () => {
        const restored = await services.contexts.restoreVersion(NUXT4_CONTEXT_ID, 1)
        expect(restored.context.draft?.note).toBe('Restauration de la v1')
        expect(restored.context.publishedVersion?.number).toBe(4)
        await expect(services.contexts.restoreVersion(NUXT4_CONTEXT_ID, 99)).rejects.toBeInstanceOf(
          ContextNotFoundError,
        )
      })
    })

    describe('taxonomie', () => {
      it('listTags : les 34 tags ; previewTagMerge : impact de la maquette 17', async () => {
        expect(await services.taxonomy.listTags()).toHaveLength(34)
        expect(await services.taxonomy.previewTagMerge(['vue3', 'vuejs'], 'vue')).toEqual({
          affectedContexts: 7,
          affectedPublished: 5,
          duplicatesAvoided: 2,
        })
      })

      it('renameTag, mergeTags, deleteTags ; tag inconnu refusé', async () => {
        await services.taxonomy.renameTag('a11y', 'accessibilite')
        await services.taxonomy.mergeTags(['vue3', 'vuejs'], 'vue')
        await services.taxonomy.deleteTags(['docker', 'seo'])
        const names = (await services.taxonomy.listTags()).map((tag) => tag.name)
        expect(names).toContain('accessibilite')
        for (const gone of ['a11y', 'vue3', 'vuejs', 'docker', 'seo'])
          expect(names).not.toContain(gone)
        await expect(services.taxonomy.renameTag('inconnu', 'x')).rejects.toMatchObject({
          violation: 'unknown-tag',
        })
      })

      it('collections : création, renommage, suppression avec cible ; règles protégées', async () => {
        const created = await services.taxonomy.createCollection({ name: 'Tests', description: '' })
        expect(created).toMatchObject({ id: 'tests', name: 'Tests', contextCount: 0 })
        const renamed = await services.taxonomy.updateCollection('tests', {
          name: 'Tests bis',
          description: 'Renommée',
        })
        expect(renamed.name).toBe('Tests bis')
        await expect(
          services.taxonomy.updateCollection(UNCATEGORIZED_COLLECTION_ID, {
            name: 'X',
            description: '',
          }),
        ).rejects.toBeInstanceOf(TaxonomyRuleError)
        await expect(
          services.taxonomy.deleteCollection({
            deletedId: 'tests',
            targetId: null,
            addFormerNameAsTag: false,
          }),
        ).rejects.toMatchObject({ violation: 'deletion-target-required' })
        await services.taxonomy.deleteCollection({
          deletedId: 'tests',
          targetId: UNCATEGORIZED_COLLECTION_ID,
          addFormerNameAsTag: false,
        })
        const collections = await services.taxonomy.listCollections()
        expect(collections.some((c) => c.id === 'tests')).toBe(false)
        expect(collections.at(-1)).toMatchObject({ id: UNCATEGORIZED_COLLECTION_ID, system: true })
      })
    })

    describe('jetons d’agent', () => {
      it('issue : jeton mnemo_ affiché une fois, en tête de liste, actif, 90 jours par défaut', async () => {
        const { token, apiToken } = await services.tokens.issue({
          label: 'Contrat',
          lifetimeDays: 90,
        })
        expect(token).toMatch(/^mnemo_/)
        expect(apiToken).toMatchObject({ label: 'Contrat', status: 'active', revokedAt: null })
        expect(apiToken.expiresAt).not.toBeNull()
        const [first] = await services.tokens.list()
        expect(first?.id).toBe(apiToken.id)
        expect(JSON.stringify(await services.tokens.list())).not.toContain(token)
      })

      it('issue sans expiration', async () => {
        const { apiToken } = await services.tokens.issue({ label: 'CI', lifetimeDays: null })
        expect(apiToken.expiresAt).toBeNull()
      })

      it('revoke : statut révoqué, toujours listé', async () => {
        const { apiToken } = await services.tokens.issue({ label: 'À révoquer', lifetimeDays: 30 })
        const revoked = await services.tokens.revoke(apiToken.id)
        expect(revoked).toMatchObject({ id: apiToken.id, status: 'revoked' })
        expect(revoked.revokedAt).not.toBeNull()
        const listed = (await services.tokens.list()).find((token) => token.id === apiToken.id)
        expect(listed?.status).toBe('revoked')
      })

      it('revoke d’un jeton inconnu : ContextNotFoundError', async () => {
        await expect(services.tokens.revoke('inconnu')).rejects.toBeInstanceOf(ContextNotFoundError)
      })
    })

    describe('accueil « À traiter » (SPEC-UX §1)', () => {
      it('myDrafts : mes brouillons seulement, le plus récent d’abord, avec leurs blocages', async () => {
        const drafts = await services.contexts.myDrafts()
        expect(drafts).toHaveLength(8)
        expect(drafts.map((draft) => draft.id)).not.toContain('ctx-glossary')
        expect(drafts.find((draft) => draft.id === NUXT4_CONTEXT_ID)).toMatchObject({
          version: 5,
          published: true,
          blockers: ['secret-detected'],
        })
        const dates = drafts.map((draft) => draft.updatedAt)
        expect(dates).toEqual([...dates].sort().reverse())
      })

      it('openQuestions : sans réponse, workspaces ouverts du lecteur, la plus ancienne d’abord', async () => {
        const { items: open, total } = await services.workspaces.openQuestions()
        expect(total).toBe(2)
        expect(open.map(({ workspace, entry }) => [workspace.slug, entry.seq])).toEqual([
          ['avis-clients', 25],
          ['migration-auth', 46],
        ])
        expect(open[0]?.workspace.title).toBe('Avis clients')
      })

      it('validateMissions : une mission modifiée entre-temps est rendue en conflit, les autres validées', async () => {
        const { items } = await services.missions.list({
          filter: 'to_validate',
          tags: [],
          repo: null,
          batchId: OFFLINE_BATCH_ID,
        })
        const shown = items.slice(0, 3)
        const [, changed] = shown
        if (changed === undefined) throw new Error('lot « Perf déconnecté » incomplet')
        const { mission } = await services.missions.get(changed.slug)
        await services.missions.update(changed.slug, {
          title: mission.title,
          summary: mission.summary,
          prompt: mission.prompt,
          priority: 'P3',
          tags: mission.tags,
          batchId: mission.origin.batchId,
          expectedUpdatedAt: mission.updatedAt,
        })
        const result = await validateMissions(services.missions, shown)
        expect(result.validated.map((detail) => detail.mission.slug)).toEqual([
          shown[0]?.slug,
          shown[2]?.slug,
        ])
        expect(result.validated.every((detail) => detail.mission.status === 'ready')).toBe(true)
        expect(result.conflicts).toEqual([changed.slug])
        expect(result.failed).toEqual([])
        expect((await services.missions.get(changed.slug)).mission.status).toBe('draft')
      })
    })

    describe('navigation', () => {
      it('getOverview : utilisateur, compteurs de portées et tags', async () => {
        const overview = await services.overview.getOverview()
        expect(overview).toMatchObject({
          workspaceName: 'Espace AlloVoisins',
          currentUser: { name: 'Brice', avatarUrl: null },
          // 42 contextes dont 3 archivés, non comptés (total comme portées).
          contextCount: 39,
          scopeCounts: { personal: 5, project: 11, team: 23 },
          mcpServer: { status: 'online' },
          openWorkspaceCount: 4,
          missionTodoCount: 17,
          // 11 à valider (lot « Perf déconnecté » compris), #25 d'avis-clients et #46 de
          // migration-auth, 8 brouillons tenus par Brice.
          inbox: { toValidate: 11, openQuestions: 2, myDrafts: 8 },
        })
        expect(overview.tagNames).toHaveLength(34)
      })
    })

    describe('workspaces', () => {
      const SLUG = 'migration-auth'

      it('list : ouverts par défaut (maquette 23), compteurs par statut', async () => {
        const list = await services.workspaces.list('open')
        expect(list.counts).toEqual({ open: 4, closed: 1, all: 5 })
        expect(
          list.items.map((item) => [
            item.workspace.slug,
            item.activeSessions,
            item.sessionCount,
            item.claimCount,
            item.displayStatus,
          ]),
        ).toEqual([
          ['migration-auth', 3, 4, 2, 'open'],
          ['refonte-recherche', 1, 2, 1, 'open'],
          ['avis-clients', 0, 5, 0, 'open'],
          ['perf-lcp-home', 0, 1, 0, 'inactive'],
        ])
        const closed = await services.workspaces.list('closed')
        expect(closed.items.map((item) => item.workspace.slug)).toEqual(['upgrade-node-24'])
      })

      it('get : participants, claims actifs, contextes liés, compteurs (maquette 26)', async () => {
        const detail = await services.workspaces.get(SLUG)
        expect(detail.entryCount).toBe(48)
        expect(detail.createdByName).toBe('Brice')
        expect(detail.participants.map((p) => [p.session.sessionLabel, p.active])).toEqual([
          ['web-1', true],
          ['web-2', true],
          ['api-1', true],
          ['tests-1', false],
        ])
        expect(detail.claims.map((claim) => claim.area).sort()).toEqual([
          'apps/web/src/auth/**',
          'server/api/auth/**',
        ])
        expect(detail.linkedContexts.map((context) => [context.title, context.version])).toEqual([
          ['Conventions Nuxt 4 — composables & auto-imports', 4],
          ['Checklist accessibilité des composants', 2],
        ])
      })

      it('get : un slug inconnu lève WorkspaceNotFoundError', async () => {
        await expect(services.workspaces.get('inconnu')).rejects.toBeInstanceOf(
          WorkspaceNotFoundError,
        )
      })

      it('readEntries : par curseur et vers le passé', async () => {
        const latest = await services.workspaces.readEntries(SLUG, { before: 49, limit: 7 })
        expect(latest.entries.map((entry) => entry.seq)).toEqual([42, 43, 44, 45, 46, 47, 48])
        expect(latest.hasMore).toBe(true)
        const forward = await services.workspaces.readEntries(SLUG, { since: 47, limit: 10 })
        expect(forward).toMatchObject({ nextSeq: 49, hasMore: false })
        expect(forward.entries[0]).toMatchObject({
          seq: 47,
          kind: 'decision',
          author: { sessionLabel: 'api-1', userName: 'Brice', repo: 'allovoisins/api' },
        })
      })

      it('postEntry : publiée comme brice · ui, secret masqué par le serveur', async () => {
        const entry = await services.workspaces.postEntry(SLUG, {
          kind: 'note',
          body: 'Clé STRIPE=sk_live_51HxAbCdEfGh123',
        })
        expect(entry).toMatchObject({
          seq: 49,
          body: 'Clé STRIPE=[secret masqué]',
          redactions: 1,
          author: { userName: 'Brice', sessionLabel: 'ui' },
        })
        const page = await services.workspaces.readEntries(SLUG, { since: 49, limit: 5 })
        expect(page.entries.map((e) => e.seq)).toEqual([49])
      })

      it('postEntry avec replyTo : la question est résolue partout, secret masqué dans la réponse', async () => {
        const entry = await services.workspaces.postEntry(SLUG, {
          kind: 'decision',
          body: '1. Refresh silencieux. Clé STRIPE=sk_live_51HxAbCdEfGh123',
          replyTo: 46,
        })
        expect(entry).toMatchObject({
          seq: 49,
          kind: 'decision',
          replyTo: 46,
          body: '1. Refresh silencieux. Clé STRIPE=[secret masqué]',
          redactions: 1,
        })
        const detail = await services.workspaces.get(SLUG)
        expect(detail.openQuestions).toEqual([])
        expect(detail.resolvedQuestionCount).toBe(6)
        const { items: open } = await services.workspaces.openQuestions()
        expect(open.map(({ workspace }) => workspace.slug)).toEqual(['avis-clients'])
      })

      it('postEntry avec replyTo : refusé hors note/décision, vers une non-question ou une entrée absente', async () => {
        const reply = (kind: 'note' | 'question', replyTo: number) =>
          services.workspaces.postEntry(SLUG, { kind, body: 'Réponse', replyTo })
        await expect(reply('question', 46)).rejects.toMatchObject({
          constructor: WorkspaceRuleError,
          violation: 'reply-not-allowed',
        })
        await expect(reply('note', 47)).rejects.toMatchObject({
          constructor: WorkspaceRuleError,
          violation: 'reply-not-a-question',
        })
        await expect(reply('note', 999)).rejects.toMatchObject({
          constructor: WorkspaceRuleError,
          violation: 'unknown-entry',
        })
        expect((await services.workspaces.get(SLUG)).entryCount).toBe(48)
      })

      it('forceReleaseClaim : le claim disparaît, une entrée système prévient le détenteur', async () => {
        const [claim] = (await services.workspaces.get(SLUG)).claims
        if (!claim) throw new Error('claim de fixture manquant')
        await services.workspaces.forceReleaseClaim(SLUG, claim.id)
        const detail = await services.workspaces.get(SLUG)
        expect(detail.claims.map((held) => held.id)).not.toContain(claim.id)
        const [entry] = (await services.workspaces.readEntries(SLUG, { since: 49, limit: 1 }))
          .entries
        expect(entry).toMatchObject({ kind: 'system', author: { system: 'claim' } })
        expect(entry?.body).toContain(`a libéré de force ${claim.area}`)
      })

      it('create puis close : lecture seule ensuite (WorkspaceClosedError)', async () => {
        const created = await services.workspaces.create({
          title: 'Contrat des adapters',
          slug: 'contrat-adapters',
          goal: 'Vérifier les deux adapters',
          repos: ['allovoisins/front'],
          linkedContextIds: [],
        })
        expect(created).toMatchObject({ displayStatus: 'open', entryCount: 1 })
        await expect(
          services.workspaces.create({ ...DRAFT_WORKSPACE, slug: 'contrat-adapters' }),
        ).rejects.toMatchObject({ violation: 'slug-taken' })
        const closed = await services.workspaces.close('contrat-adapters')
        expect(closed).toMatchObject({ displayStatus: 'closed', claims: [], closedByName: 'Brice' })
        await expect(
          services.workspaces.postEntry('contrat-adapters', { kind: 'note', body: 'x' }),
        ).rejects.toBeInstanceOf(WorkspaceClosedError)
      })

      // Aucune question n'est postée après un réglage, ni de test envoyé : rien ne part vers Teams.
      it('updateSettings : webhook Teams configuré puis retiré, jamais renvoyé', async () => {
        expect((await services.workspaces.get(SLUG)).notifyWebhookConfigured).toBe(false)
        const set = await services.workspaces.updateSettings(SLUG, { notifyWebhook: TEAMS_WEBHOOK })
        expect(set.notifyWebhookConfigured).toBe(true)
        expect(JSON.stringify(set)).not.toContain('logic.azure.com')
        expect(set.entryCount).toBe(49)
        const removed = await services.workspaces.updateSettings(SLUG, { notifyWebhook: null })
        expect(removed.notifyWebhookConfigured).toBe(false)
        const [entry] = (await services.workspaces.readEntries(SLUG, { since: 50, limit: 1 }))
          .entries
        expect(entry?.body).toBe('Brice a retiré la notification Teams des questions.')
      })

      it('updateSettings : URL hors allowlist refusée, test sans webhook refusé', async () => {
        await expect(
          services.workspaces.updateSettings(SLUG, {
            notifyWebhook: 'https://logic.azure.com.evil.io/hook',
          }),
        ).rejects.toMatchObject({ violation: 'notify-webhook-invalid' })
        await expect(services.workspaces.sendTestNotification(SLUG)).rejects.toMatchObject({
          violation: 'notify-webhook-missing',
        })
      })

      it('create avec un webhook Teams : configuré dès la création', async () => {
        const created = await services.workspaces.create({
          ...DRAFT_WORKSPACE,
          slug: 'avec-teams',
          notifyWebhook: TEAMS_WEBHOOK,
        })
        expect(created.notifyWebhookConfigured).toBe(true)
        await expect(
          services.workspaces.create({
            ...DRAFT_WORKSPACE,
            slug: 'teams-refuse',
            notifyWebhook: 'http://prod-1.logic.azure.com/hook',
          }),
        ).rejects.toBeInstanceOf(WorkspaceRuleError)
      })

      it('delete : un workspace ouvert est refusé (workspace-open), il reste lisible', async () => {
        await expect(services.workspaces.delete(SLUG)).rejects.toMatchObject({
          violation: 'workspace-open',
        })
        expect((await services.workspaces.get(SLUG)).workspace.status).toBe('open')
      })

      it('delete : un workspace fermé disparaît (détail 404, liste), les autres restent', async () => {
        await services.workspaces.delete('upgrade-node-24')
        await expect(services.workspaces.get('upgrade-node-24')).rejects.toBeInstanceOf(
          WorkspaceNotFoundError,
        )
        expect((await services.workspaces.list('closed')).items).toEqual([])
        expect((await services.workspaces.list('all')).counts.all).toBe(4)
        await expect(services.workspaces.delete('upgrade-node-24')).rejects.toBeInstanceOf(
          WorkspaceNotFoundError,
        )
      })

      it('delete : refusé tant qu’une mission vivante est rattachée, puis les missions closes sont détachées', async () => {
        await services.workspaces.create({ ...DRAFT_WORKSPACE, slug: 'a-supprimer' })
        const created = await services.missions.create(
          newMission('Rattachée à supprimer', { workspace: 'a-supprimer' }),
        )
        await services.workspaces.close('a-supprimer')
        await expect(services.workspaces.delete('a-supprimer')).rejects.toMatchObject({
          violation: 'workspace-has-live-missions',
        })
        await services.missions.drop(created.mission.slug, 'Obsolète')
        await services.workspaces.delete('a-supprimer')
        await expect(services.workspaces.get('a-supprimer')).rejects.toBeInstanceOf(
          WorkspaceNotFoundError,
        )
        const detached = await services.missions.get(created.mission.slug)
        expect(detached.mission.workspaceId).toBeNull()
        expect(detached.mission.status).toBe('dropped')
      })
    })

    describe('missions', () => {
      const TODO_QUERY = { filter: 'todo', tags: [], repo: null, batchId: null } as const

      it('list : « À traiter » par défaut, tri priorité puis ancienneté, compteurs (trois lots)', async () => {
        const list = await services.missions.list(TODO_QUERY)
        expect(list.counts).toEqual({
          todo: 17,
          to_validate: 11,
          ready: 4,
          in_progress: 2,
          archived: 3,
          all: 20,
        })
        // Maquette 31 (4 à traiter) : la file filtrée sur le lot de l'audit.
        const audit = await services.missions.list({ ...TODO_QUERY, batchId: AUDIT_BATCH_ID })
        expect(audit.counts).toEqual({
          todo: 4,
          to_validate: 1,
          ready: 2,
          in_progress: 1,
          archived: 2,
          all: 6,
        })
        // Le lot « Perf déconnecté », le plus ancien, passe en tête de chaque priorité.
        expect(list.items.map((item) => [item.priority, item.slug, item.status])).toEqual([
          ['P1', 'perf-deconnecte-1', 'draft'],
          ['P1', 'perf-deconnecte-2', 'draft'],
          ['P1', 'perf-deconnecte-3', 'draft'],
          ['P1', 'perf-deconnecte-4', 'draft'],
          ['P1', 'perf-lcp-carrousel', 'ready'],
          ['P1', 'perf-precharger-polices', 'in_progress'],
          ['P1', 'auth-endpoint-session', 'in_progress'],
          ['P1', 'auth-session-web', 'ready'],
          ['P1', 'auth-session-ios', 'ready'],
          ['P2', 'perf-deconnecte-5', 'draft'],
          ['P2', 'perf-deconnecte-6', 'draft'],
          ['P2', 'perf-deconnecte-7', 'draft'],
          ['P2', 'perf-deconnecte-8', 'draft'],
          ['P2', 'perf-deconnecte-9', 'draft'],
          ['P2', 'perf-deconnecte-10', 'draft'],
          ['P2', 'perf-decouper-chunk-vendor', 'ready'],
          ['P2', 'perf-hydratation-footer', 'draft'],
        ])
        expect(list.items.every((item) => !('prompt' in item))).toBe(true)
      })

      it('list : filtres tags (tous requis), archivées, lot', async () => {
        const fonts = await services.missions.list({ ...TODO_QUERY, tags: ['perf', 'fonts'] })
        expect(fonts.items.map((item) => item.slug)).toEqual(['perf-precharger-polices'])
        const archived = await services.missions.list({ ...TODO_QUERY, filter: 'archived' })
        expect(archived.items.map((item) => item.status).sort()).toEqual([
          'done',
          'done',
          'dropped',
        ])
        const batch = await services.missions.list({ ...TODO_QUERY, batchId: AUDIT_BATCH_ID })
        expect(batch.counts.all).toBe(6)
      })

      it('list : facettes Tags et Repo limitées aux missions de l’onglet, indépendantes des tags choisis', async () => {
        const ready = await services.missions.list({ ...TODO_QUERY, filter: 'ready' })
        const all = await services.missions.list({ ...TODO_QUERY, filter: 'all', tags: ['lcp'] })
        const everyone = await services.missions.list({ ...TODO_QUERY, filter: 'all' })
        expect(all.facets).toEqual(everyone.facets)
        expect(all.facets.tags).toContain('fonts')
        expect(ready.facets.tags).not.toContain('fonts')
        expect(ready.facets.tags.length).toBeGreaterThan(0)
        expect(ready.facets.tags.every((tag) => everyone.facets.tags.includes(tag))).toBe(true)
        expect(all.facets.repos).toEqual([
          'allovoisins/api',
          'allovoisins/front',
          'allovoisins/ilokyou',
          'allovoisins/ios',
        ])
      })

      it('list : facette Lot, tous les lots visibles quels que soient les filtres', async () => {
        // Lot de la migration créé il y a 3 h, après celui de l'audit.
        const lots = [
          { batchId: AUTH_BATCH_ID, label: 'Migration auth · sessions Nitro' },
          { batchId: AUDIT_BATCH_ID, label: 'Audit perf · page d’accueil Nuxt' },
          { batchId: OFFLINE_BATCH_ID, label: 'Perf déconnecté' },
        ]
        const all = await services.missions.list({ ...TODO_QUERY, filter: 'all' })
        expect(all.facets.batches).toEqual(lots)
        const filtered = await services.missions.list({
          ...TODO_QUERY,
          batchId: AUDIT_BATCH_ID,
          tags: ['fonts'],
        })
        expect(filtered.facets.batches).toEqual(lots)
        // Une modification ne déplace pas un lot ; une création, si.
        await services.missions.drop('perf-lcp-carrousel', 'Reporté')
        const ids = async () =>
          (await services.missions.list({ ...TODO_QUERY, filter: 'all' })).facets.batches.map(
            ({ batchId }) => batchId,
          )
        expect(await ids()).toEqual(lots.map(({ batchId }) => batchId))
        await services.missions.create(
          newMission('Suite de l’audit', {
            origin: { label: 'Audit (suite)', batchId: AUDIT_BATCH_ID },
          }),
        )
        expect(await ids()).toEqual([AUDIT_BATCH_ID, AUTH_BATCH_ID, OFFLINE_BATCH_ID])
      })

      it('batch : bloc « Origine » du lot', async () => {
        const batch = await services.missions.batch(AUDIT_BATCH_ID)
        expect(batch).toMatchObject({
          label: 'Audit perf · page d’accueil Nuxt',
          repo: 'allovoisins/front',
          commit: 'a41c9e2',
          total: 6,
          counts: { draft: 1, ready: 2, in_progress: 1, done: 1, dropped: 1, expired: 0 },
        })
        expect(batch.session?.sessionLabel).toBe('perf-1')
      })

      it('batch : un lot inconnu lève MissionBatchNotFoundError', async () => {
        await expect(services.missions.batch('lot-inconnu')).rejects.toBeInstanceOf(
          MissionBatchNotFoundError,
        )
      })

      it('purgeBatch : refusé tant qu’une mission du lot est vivante (batch-not-closed), rien n’est supprimé', async () => {
        const purge = services.missions.purgeBatch(AUDIT_BATCH_ID)
        await expect(purge).rejects.toBeInstanceOf(MissionTransitionError)
        await expect(purge).rejects.toMatchObject({
          refusal: { rejection: 'batch-not-closed', command: 'purge' },
        })
        expect((await services.missions.batch(AUDIT_BATCH_ID)).total).toBe(6)
      })

      it('purgeBatch : un lot clos est supprimé, les autres lots restent', async () => {
        const first = await services.missions.create(newMission('Lot à purger 1'))
        const second = await services.missions.create(newMission('Lot à purger 2'))
        await services.missions.drop(first.mission.slug, 'Obsolète')
        await services.missions.drop(second.mission.slug, 'Obsolète')
        expect(await services.missions.purgeBatch(CONTRACT_BATCH)).toBe(2)
        await expect(services.missions.get(first.mission.slug)).rejects.toBeInstanceOf(
          MissionNotFoundError,
        )
        await expect(services.missions.batch(CONTRACT_BATCH)).rejects.toBeInstanceOf(
          MissionBatchNotFoundError,
        )
        expect((await services.missions.batch(AUDIT_BATCH_ID)).total).toBe(6)
      })

      it('purgeBatch : un lot inconnu lève MissionBatchNotFoundError', async () => {
        await expect(services.missions.purgeBatch('lot-inconnu')).rejects.toBeInstanceOf(
          MissionBatchNotFoundError,
        )
      })

      it('get : prompt, contexte lié publié, historique (maquette 35)', async () => {
        const detail = await services.missions.get('perf-lcp-carrousel')
        expect(detail.mission.prompt).toContain('## Critères d’acceptation')
        expect(detail.linkedContexts.map((context) => context.slug)).toEqual([NUXT4_SLUG])
        expect(detail.events.map((event) => event.type)).toEqual(['created', 'validated'])
        await expect(services.missions.get('inconnue')).rejects.toBeInstanceOf(MissionNotFoundError)
      })

      it('validate puis drop (raison obligatoire) puis reopen', async () => {
        const validated = await services.missions.validate('perf-hydratation-footer')
        expect(validated.mission).toMatchObject({ status: 'ready', validation: { by: 'brice' } })
        expect(validated.userNames).toMatchObject({ brice: 'Brice' })
        await expect(
          services.missions.drop('perf-hydratation-footer', '  '),
        ).rejects.toBeInstanceOf(MissionTransitionError)
        const dropped = await services.missions.drop('perf-hydratation-footer', 'Doublon')
        expect(dropped.mission).toMatchObject({ status: 'dropped', dropReason: 'Doublon' })
        const reopened = await services.missions.reopen('perf-hydratation-footer')
        expect(reopened.mission).toMatchObject({ status: 'ready', dropReason: null })
      })

      it('validate / drop / release : garde expectedUpdatedAt (MissionConflictError), sans effet', async () => {
        const { mission } = await services.missions.get('perf-lcp-carrousel')
        const seen = mission.updatedAt
        const edited = await services.missions.update('perf-lcp-carrousel', {
          title: mission.title,
          summary: mission.summary,
          prompt: mission.prompt,
          priority: 'P3',
          tags: mission.tags,
          batchId: mission.origin.batchId,
          expectedUpdatedAt: seen,
        })
        const stale = services.missions.drop('perf-lcp-carrousel', 'Doublon', seen)
        await expect(stale).rejects.toBeInstanceOf(MissionConflictError)
        await expect(stale).rejects.toMatchObject({
          slug: 'perf-lcp-carrousel',
          updatedAt: edited.mission.updatedAt,
        })
        // Prête et validée, modifiée : elle repasse à valider (validation retirée).
        expect((await services.missions.get('perf-lcp-carrousel')).mission.status).toBe('draft')
        const revalidated = await services.missions.validate(
          'perf-lcp-carrousel',
          edited.mission.updatedAt,
        )
        const dropped = await services.missions.drop(
          'perf-lcp-carrousel',
          'Doublon',
          revalidated.mission.updatedAt,
        )
        expect(dropped.mission.status).toBe('dropped')

        await expect(
          services.missions.validate('perf-hydratation-footer', '2000-01-01T00:00:00.000Z'),
        ).rejects.toBeInstanceOf(MissionConflictError)
        await expect(
          services.missions.release('perf-precharger-polices', '2000-01-01T00:00:00.000Z'),
        ).rejects.toBeInstanceOf(MissionConflictError)
      })

      it('reject : la mission à valider disparaît ; une action sur un mauvais statut est refusée', async () => {
        await services.missions.reject('perf-hydratation-footer', 'Hors sujet')
        await expect(services.missions.get('perf-hydratation-footer')).rejects.toBeInstanceOf(
          MissionNotFoundError,
        )
        await expect(services.missions.validate('perf-lcp-carrousel')).rejects.toBeInstanceOf(
          MissionTransitionError,
        )
      })

      it('release : la mission en cours redevient prête', async () => {
        const released = await services.missions.release('perf-precharger-polices')
        expect(released.mission).toMatchObject({ status: 'ready', claim: null })
        expect(released.events.at(-1)).toMatchObject({ type: 'released', detail: 'forcée' })
      })

      it('update : garde de version (MissionConflictError) et relecture (MissionRuleError)', async () => {
        const { mission } = await services.missions.get('perf-lcp-carrousel')
        const command = {
          title: mission.title,
          summary: mission.summary,
          prompt: mission.prompt,
          priority: 'P2',
          tags: mission.tags,
          batchId: mission.origin.batchId,
          expectedUpdatedAt: mission.updatedAt,
        } as const
        expect(mission.humanApproved).toBe(true)
        const updated = await services.missions.update('perf-lcp-carrousel', command)
        expect(updated.mission.priority).toBe('P2')
        // Créée par une session, validation retirée : plus approuvée par un humain.
        expect(updated.mission).toMatchObject({
          status: 'draft',
          validation: null,
          humanApproved: false,
        })
        expect(updated.events.at(-1)).toMatchObject({
          type: 'edited',
          detail: 'priorité (validation retirée)',
        })
        const conflict = services.missions.update('perf-lcp-carrousel', command)
        await expect(conflict).rejects.toBeInstanceOf(MissionConflictError)
        await expect(conflict).rejects.toMatchObject({
          slug: 'perf-lcp-carrousel',
          updatedAt: updated.mission.updatedAt,
        })
        await expect(
          services.missions.update('perf-lcp-carrousel', {
            ...command,
            prompt: '## Objectif\nRien.',
            expectedUpdatedAt: updated.mission.updatedAt,
          }),
        ).rejects.toBeInstanceOf(MissionRuleError)
      })

      it('update : change le lot d’une mission sans lien, refusé si elle en a (batch-locked)', async () => {
        const move = async (slug: string, batchId: string | null) => {
          const { mission } = await services.missions.get(slug)
          return services.missions.update(slug, {
            title: mission.title,
            summary: mission.summary,
            prompt: mission.prompt,
            priority: mission.priority,
            tags: mission.tags,
            batchId,
            expectedUpdatedAt: mission.updatedAt,
          })
        }
        const { mission, events } = await move('perf-hydratation-footer', 'github-issues')
        expect(mission.origin.batchId).toBe('github-issues')
        expect(mission.batchedAt).toBe(mission.updatedAt)
        expect(events.at(-1)).toMatchObject({ type: 'edited', detail: 'lot' })
        expect((await services.missions.batch('github-issues')).total).toBe(1)

        const dependent = await services.missions.create(
          newMission('Après le footer', {
            origin: { label: 'Contrat', batchId: 'github-issues' },
            dependsOn: ['perf-hydratation-footer'],
          }),
        )
        for (const slug of ['perf-hydratation-footer', dependent.mission.slug]) {
          const refused = move(slug, null)
          await expect(refused).rejects.toBeInstanceOf(MissionRuleError)
          await expect(refused).rejects.toMatchObject({ violations: ['batch-locked'] })
        }
      })

      it('create : prête directement (humain), refusée sans gabarit complet', async () => {
        const created = await services.missions.create({
          title: 'Mission du contrat',
          summary: 'Créée par la suite de contrat',
          prompt: LCP_PROMPT,
          priority: 'P3',
          tags: ['testing'],
          scope: { kind: 'team', team: 'allovoisins' },
          origin: { label: 'Contrat des adapters', batchId: null },
          codeRef: { repo: 'allovoisins/front', commit: 'a41c9e2', files: [] },
          linkedContextIds: [],
          dependsOn: [],
          workspace: null,
        })
        expect(created.mission).toMatchObject({ slug: 'mission-du-contrat', status: 'ready' })
        await expect(
          services.missions.create({
            title: 'Incomplète',
            summary: 'Sans gabarit',
            prompt: '## Objectif\nRien.',
            priority: 'P3',
            tags: [],
            scope: { kind: 'personal' },
            origin: { label: 'Contrat', batchId: null },
            codeRef: { repo: 'allovoisins/front', commit: 'a41c9e2', files: [] },
            linkedContextIds: [],
            dependsOn: [],
            workspace: null,
          }),
        ).rejects.toBeInstanceOf(MissionRuleError)
      })

      it.each([
        ['brouillon jamais publié', 'ctx-vue-migration'],
        ['archivé', 'ctx-github-actions'],
        ['inconnu', 'ctx-inconnu'],
      ])('create : contexte lié %s refusé (unknown-context)', async (_label, contextId) => {
        const creation = services.missions.create({
          title: 'Mission liée',
          summary: 'Contexte lié non publié',
          prompt: LCP_PROMPT,
          priority: 'P3',
          tags: [],
          scope: { kind: 'team', team: 'allovoisins' },
          origin: { label: 'Contrat', batchId: null },
          codeRef: { repo: 'allovoisins/front', commit: 'a41c9e2', files: [] },
          linkedContextIds: [NUXT4_CONTEXT_ID, contextId],
          dependsOn: [],
          workspace: null,
        })
        await expect(creation).rejects.toBeInstanceOf(MissionRuleError)
        await expect(creation).rejects.toMatchObject({ violations: ['unknown-context'] })
      })
    })

    describe('missions : prérequis et workspace rattaché', () => {
      const ALL = { filter: 'all', tags: [], repo: null, batchId: null } as const

      it('fixtures : lot rattaché à migration-auth, une mission débloquée, une en attente', async () => {
        const ios = (await services.missions.get('auth-session-ios')).mission
        expect(ios).toMatchObject({
          status: 'ready',
          waiting: true,
          humanApproved: true,
          workspaceId: MIGRATION_AUTH_ID,
        })
        expect(ios.dependsOn.map(({ slug, status }) => [slug, status])).toEqual([
          ['auth-contrat-session', 'done'],
          ['auth-endpoint-session', 'in_progress'],
        ])
        const web = await services.missions.get('auth-session-web')
        expect(web.mission.waiting).toBe(false)
        expect(web.events.at(-1)).toMatchObject({ type: 'unblocked' })
        const lot = await services.missions.list({ ...ALL, batchId: AUTH_BATCH_ID })
        expect(lot.items.filter((item) => item.waiting).map((item) => item.slug)).toEqual([
          'auth-session-ios',
        ])
        const footer = await services.missions.get('perf-hydratation-footer')
        expect(footer.mission.humanApproved).toBe(false)
      })

      it('create avec dependsOn : en attente, prise refusée tant que le prérequis n’est pas terminé', async () => {
        const contract = await services.missions.create(newMission('Contrat du lot'))
        const web = await services.missions.create(
          newMission('Web du lot', { dependsOn: [contract.mission.slug] }),
        )
        expect(web.mission).toMatchObject({ status: 'ready', waiting: true, humanApproved: true })
        expect(web.mission.dependsOn).toEqual([
          { slug: contract.mission.slug, title: 'Contrat du lot', status: 'ready' },
        ])
        const lot = await services.missions.list({ ...ALL, batchId: CONTRACT_BATCH })
        expect(lot.items.map((item) => [item.slug, item.waiting])).toEqual([
          [contract.mission.slug, false],
          [web.mission.slug, true],
        ])
        const take = sessions.take(web.mission.slug)
        await expect(take).rejects.toBeInstanceOf(MissionTransitionError)
        await expect(take).rejects.toMatchObject({
          refusal: { rejection: 'prerequisites-pending' },
        })
      })

      it('complete du dernier prérequis : la dépendante est débloquée, puis prenable', async () => {
        const first = await services.missions.create(newMission('Premier prérequis'))
        const second = await services.missions.create(newMission('Second prérequis'))
        const slugs = [first.mission.slug, second.mission.slug]
        const dependent = await services.missions.create(
          newMission('Dépendante', { dependsOn: slugs }),
        )
        const slug = dependent.mission.slug
        await sessions.complete(slugs[0] ?? '', await sessions.take(slugs[0] ?? ''))
        const halfway = await services.missions.get(slug)
        expect(halfway.mission.waiting).toBe(true)
        expect(halfway.events.map((event) => event.type)).toEqual(['created'])
        await sessions.complete(slugs[1] ?? '', await sessions.take(slugs[1] ?? ''))
        const unblocked = await services.missions.get(slug)
        expect(unblocked.mission).toMatchObject({ status: 'ready', waiting: false })
        expect(unblocked.mission.dependsOn.map((prereq) => prereq.status)).toEqual(['done', 'done'])
        expect(unblocked.events.at(-1)).toMatchObject({
          type: 'unblocked',
          detail: 'prérequis terminés',
        })
        await expect(sessions.take(slug)).resolves.toEqual(expect.any(String))
      })

      it.each([
        ['d’un autre lot', ['perf-lcp-carrousel'], ['dependency-outside-batch']],
        ['inconnue', ['inconnue'], ['unknown-dependency']],
        [
          'en double',
          ['perf-lcp-carrousel', 'perf-lcp-carrousel'],
          ['duplicate-dependency', 'dependency-outside-batch'],
        ],
      ])('create : dépendance %s refusée', async (_label, dependsOn, violations) => {
        const creation = services.missions.create(newMission('Refusée', { dependsOn }))
        await expect(creation).rejects.toBeInstanceOf(MissionRuleError)
        await expect(creation).rejects.toMatchObject({ violations })
      })

      it('reject : refusé tant qu’une mission en dépend (has-dependents)', async () => {
        const dependent = await services.missions.create(
          newMission('Après le footer', {
            origin: { label: 'Contrat', batchId: AUDIT_BATCH_ID },
            dependsOn: ['perf-hydratation-footer'],
          }),
        )
        expect(dependent.mission.waiting).toBe(true)
        const rejection = services.missions.reject('perf-hydratation-footer', null)
        await expect(rejection).rejects.toBeInstanceOf(MissionTransitionError)
        await expect(rejection).rejects.toMatchObject({ refusal: { rejection: 'has-dependents' } })
        expect((await services.missions.get('perf-hydratation-footer')).mission.status).toBe(
          'draft',
        )
      })

      /**
       * Prochain `seq` du journal de migration-auth (numérotation sans trou), lu avant d'agir : le
       * test ne dépend pas du nombre d'entrées des fixtures.
       */
      async function journalCursor(): Promise<number> {
        return (await services.workspaces.get('migration-auth')).entryCount + 1
      }

      /** Entrées `system/mission` écrites depuis `since`, dans l'ordre. */
      async function missionEntries(since: number): Promise<string[]> {
        const page = await services.workspaces.readEntries('migration-auth', { since, limit: 20 })
        return page.entries
          .filter((entry) => entry.kind === 'system' && 'system' in entry.author)
          .map((entry) => entry.body)
      }

      it('create rattachée à un workspace : workspaceId et entrée système « mission » au journal', async () => {
        const since = await journalCursor()
        const created = await services.missions.create(
          newMission('Rattachée au workspace', { workspace: 'migration-auth' }),
        )
        expect(created.mission.workspaceId).toBe(MIGRATION_AUTH_ID)
        const page = await services.workspaces.readEntries('migration-auth', { since, limit: 5 })
        expect(page.entries).toEqual([
          expect.objectContaining({
            seq: since,
            kind: 'system',
            author: { system: 'mission' },
            body: 'Mission « Rattachée au workspace » créée (prête)',
          }),
        ])
      })

      it('missions rattachées : prise, fin, déblocage puis abandon écrits au journal', async () => {
        const since = await journalCursor()
        const contract = await services.missions.create(
          newMission('Contrat suivi', { workspace: 'migration-auth' }),
        )
        const web = await services.missions.create(
          newMission('Web suivi', {
            workspace: 'migration-auth',
            dependsOn: [contract.mission.slug],
          }),
        )
        await sessions.complete(contract.mission.slug, await sessions.take(contract.mission.slug))
        const unblocked = await services.missions.get(web.mission.slug)
        await services.missions.drop(web.mission.slug, 'Plus utile', unblocked.mission.updatedAt)
        expect(await missionEntries(since)).toEqual([
          'Mission « Contrat suivi » créée (prête)',
          'Mission « Web suivi » créée (prête)',
          'Mission « Contrat suivi » prise par contrat-1',
          'Mission « Contrat suivi » terminée par contrat-1',
          'Mission « Web suivi » débloquée : prérequis terminés',
          'Mission « Web suivi » abandonnée : Plus utile',
        ])
      })

      it('create rattachée : personnelle, workspace inconnu ou fermé refusés', async () => {
        const personal = services.missions.create(
          newMission('Personnelle', { scope: { kind: 'personal' }, workspace: 'migration-auth' }),
        )
        await expect(personal).rejects.toMatchObject({ violations: ['personal-in-workspace'] })
        await expect(
          services.missions.create(newMission('Inconnu', { workspace: 'inconnu' })),
        ).rejects.toBeInstanceOf(WorkspaceNotFoundError)
        await expect(
          services.missions.create(newMission('Fermé', { workspace: 'upgrade-node-24' })),
        ).rejects.toBeInstanceOf(WorkspaceClosedError)
      })
    })
  })
}

/** Webhook Workflows de démo : jamais appelé (aucune question postée après le réglage). */
const TEAMS_WEBHOOK =
  'https://prod-1.westeurope.logic.azure.com/workflows/contrat/triggers/manual/paths/invoke?sig=contrat'

const DRAFT_WORKSPACE = {
  title: 'Doublon',
  slug: 'doublon',
  goal: '',
  repos: [],
  linkedContextIds: [],
}
