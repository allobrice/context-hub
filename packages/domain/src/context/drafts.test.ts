import { describe, expect, it } from 'vitest'

import { CONTEXT_FIXTURES, NUXT4_CONTEXT_ID } from '../fixtures/contexts.ts'
import { compareMyDrafts, toMyDraft } from './drafts.ts'
import type { Context } from './types.ts'

function fixture(id: string): Context {
  const record = CONTEXT_FIXTURES.find(({ context }) => context.id === id)
  if (record === undefined) throw new Error(`fixture ${id} absente`)
  return record.context
}

describe('toMyDraft', () => {
  it('révision d’un contexte publié : version suivante, secret détecté', () => {
    const draft = toMyDraft(fixture(NUXT4_CONTEXT_ID))
    expect(draft).toMatchObject({ version: 5, published: true, blockers: ['secret-detected'] })
  })

  it('contexte jamais publié : sa v1, publiable sans blocage', () => {
    const draft = toMyDraft(fixture('ctx-vue-mixins'))
    expect(draft).toMatchObject({ published: false, blockers: [] })
  })

  it('note de version vide : bloqué', () => {
    const base = fixture('ctx-vue-mixins')
    const { draft } = base
    if (draft === null) throw new Error('brouillon attendu')
    const blocked = toMyDraft({ ...base, draft: { ...draft, note: '  ' } })
    expect(blocked?.blockers).toEqual(['version-note-empty'])
  })

  it('rien à publier : publié sans révision, ou archivé', () => {
    const published = CONTEXT_FIXTURES.find(
      ({ context }) => context.status === 'published' && context.draft === null,
    )
    const archived = CONTEXT_FIXTURES.find(({ context }) => context.status === 'archived')
    expect(published && toMyDraft(published.context)).toBeNull()
    expect(
      archived && toMyDraft({ ...archived.context, draft: archived.context.publishedVersion }),
    ).toBeNull()
  })

  it('trie le plus récent d’abord', () => {
    const drafts = CONTEXT_FIXTURES.flatMap(({ context }) => toMyDraft(context) ?? [])
    const sorted = [...drafts].sort(compareMyDrafts)
    expect(sorted.map(({ updatedAt }) => updatedAt)).toEqual(
      drafts
        .map(({ updatedAt }) => updatedAt)
        .sort()
        .reverse(),
    )
  })
})
