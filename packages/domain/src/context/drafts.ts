/**
 * Brouillons à publier (accueil « À traiter », SPEC-UX §1) : les contextes jamais publiés et les
 * révisions en cours d'un utilisateur, avec ce qui bloque leur publication.
 */
import { publishBlockers, type PublishBlocker } from './publish.ts'
import { scanContent } from './scan.ts'
import type { Context, ContextId } from './types.ts'

export interface MyDraft {
  readonly id: ContextId
  readonly slug: string
  readonly title: string
  /** Texte libre de l'auteur (« Proposé depuis l'entrée #2 du workspace avis-clients… »). */
  readonly description: string
  /** Numéro de la version en préparation. */
  readonly version: number
  /** Révision d'un contexte déjà publié (sinon : jamais publié). */
  readonly published: boolean
  readonly updatedAt: string
  /**
   * Raisons qui empêchent la publication, dans l'ordre d'affichage. Le serveur ne connaît pas les
   * faux positifs marqués dans l'éditeur (copie locale) : un secret ainsi justifié reste signalé ici.
   */
  readonly blockers: readonly PublishBlocker[]
}

/** Brouillon à publier d'un contexte, ou null s'il n'y a rien à publier (archivé, sans révision). */
export function toMyDraft(context: Context): MyDraft | null {
  const { draft } = context
  if (context.status === 'archived' || draft === null) return null
  const candidate = {
    title: context.title,
    description: context.description,
    versionNote: draft.note,
    exposeAsPrompt: context.exposeAsPrompt,
  }
  return {
    id: context.id,
    slug: context.slug,
    title: context.title,
    description: context.description,
    version: draft.number,
    published: context.publishedVersion !== null,
    updatedAt: context.updatedAt,
    blockers: publishBlockers(candidate, scanContent(draft.content)),
  }
}

/** Le plus récemment modifié d'abord. */
export function compareMyDrafts(a: MyDraft, b: MyDraft): number {
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0
}
