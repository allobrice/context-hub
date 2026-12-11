/**
 * Ce qui attend le lecteur de la démo (accueil « À traiter », SPEC-UX §1), calculé comme le serveur :
 * questions sans réponse de ses workspaces ouverts, brouillons qu'il tient.
 */
import { compareMyDrafts, toMyDraft, type MyDraft } from '@mnemo/domain/context/drafts.ts'
import type { Context } from '@mnemo/domain/context/types.ts'
import { DEMO_USERS } from '@mnemo/domain/fixtures/workspaces.ts'
import {
  answeredSeqs,
  compareOpenQuestions,
  openQuestions,
} from '@mnemo/domain/workspaces/questions.ts'
import type { OpenQuestion } from '@mnemo/domain/workspaces/types.ts'

import { isReaderMember, type WorkspaceRecord } from './InMemoryStore.ts'

/** Questions ouvertes des workspaces ouverts dont le lecteur est membre, la plus ancienne d'abord. */
export function openQuestionsOf(records: readonly WorkspaceRecord[]): OpenQuestion[] {
  return records
    .filter((record) => isReaderMember(record) && record.workspace.status === 'open')
    .flatMap(({ workspace, entries }) =>
      openQuestions(entries, answeredSeqs(entries)).map((entry) => ({
        workspace: { slug: workspace.slug, title: workspace.title },
        entry,
      })),
    )
    .sort((a, b) => compareOpenQuestions(a.entry, b.entry))
}

/** Brouillons que le lecteur tient (auteur du brouillon en cours), le plus récent d'abord. */
export function myDraftsOf(contexts: readonly Context[]): MyDraft[] {
  return contexts
    .filter((context) => context.draft?.author === DEMO_USERS.brice.name)
    .flatMap((context) => toMyDraft(context) ?? [])
    .sort(compareMyDrafts)
}
