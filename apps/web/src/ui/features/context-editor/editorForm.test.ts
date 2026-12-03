import { describe, expect, it } from 'vitest'

import type { Context } from '@context-hub/domain/context/types.ts'
import { aContext, aVersion } from '@context-hub/domain/test-utils/fixtures.ts'

import {
  editorReducer,
  editorSnapshot,
  isDirty,
  newEditorState,
  stateFromDetail,
  type EditorContext,
} from './editorForm.ts'

const context: EditorContext = {
  slugEditable: true,
  collectionName: (id) => (id === 'nuxt' ? 'Nuxt' : null),
  currentUser: 'Brice',
}
const reduce = editorReducer(context)

describe('editorReducer — création (maquette 14)', () => {
  it('démarre en portée Personnel, sans modification', () => {
    const state = newEditorState('Brice')
    expect(state.values.scope).toEqual({ kind: 'personal', owner: 'brice' })
    expect(isDirty(state)).toBe(false)
  })

  it('génère l’identifiant depuis le titre et la collection, jusqu’à ce qu’on le retouche', () => {
    let state = reduce(newEditorState('Brice'), { type: 'title', title: 'Data fetching' })
    expect(state.values.slug).toBe('data-fetching')
    state = reduce(state, { type: 'collection', collectionId: 'nuxt' })
    expect(state.values.slug).toBe('nuxt/data-fetching')
    state = reduce(state, { type: 'slug', slug: 'nuxt/fetch' })
    state = reduce(state, { type: 'title', title: 'Autre titre' })
    expect(state.values.slug).toBe('nuxt/fetch')
    expect(isDirty(state)).toBe(true)
  })

  it('ne régénère pas un identifiant figé', () => {
    const frozen = editorReducer({ ...context, slugEditable: false })
    const state = frozen(
      { ...newEditorState('Brice'), values: { ...newEditorState('Brice').values, slug: 'nuxt/x' } },
      {
        type: 'title',
        title: 'Nouveau titre',
      },
    )
    expect(state.values.slug).toBe('nuxt/x')
  })

  it('préremplit le titre (« Créer « pinia ssr » » depuis la Bibliothèque)', () => {
    expect(newEditorState('Brice', 'pinia ssr').values).toMatchObject({
      title: 'pinia ssr',
      slug: 'pinia-ssr',
    })
  })
})

describe('editorReducer — portée et tags', () => {
  it('Projet fait apparaître un repo, conservé si l’on change de portée puis revient', () => {
    let state = reduce(newEditorState('Brice'), { type: 'scope', kind: 'project' })
    state = reduce(state, { type: 'repo', repo: 'allovoisins/front' })
    state = reduce(state, { type: 'scope', kind: 'team' })
    expect(state.values.scope).toEqual({ kind: 'team', team: 'allovoisins' })
    state = reduce(state, { type: 'scope', kind: 'project' })
    expect(state.values.scope).toEqual({ kind: 'project', repo: 'allovoisins/front' })
  })

  it('ajoute des tags normalisés, sans doublon, et les retire', () => {
    let state = reduce(newEditorState('Brice'), { type: 'add-tag', tag: ' Nuxt ' })
    state = reduce(state, { type: 'add-tag', tag: 'nuxt' })
    expect(state.values.tags).toEqual(['nuxt'])
    expect(reduce(state, { type: 'remove-tag', tag: 'nuxt' }).values.tags).toEqual([])
  })
})

describe('editorReducer — enregistrement et conflit', () => {
  it('« saved » remet l’indicateur de modification à zéro', () => {
    const edited = reduce(newEditorState('Brice'), { type: 'content', value: '# Titre' })
    expect(isDirty(edited)).toBe(true)
    expect(
      isDirty(reduce(edited, { type: 'saved', values: edited.values, baseVersion: null })),
    ).toBe(false)
  })

  it('« rebase » repart du contenu publié et de sa version', () => {
    const state = reduce(newEditorState('Brice'), { type: 'rebase', content: 'v5', baseVersion: 5 })
    expect(state.values.content).toBe('v5')
    expect(state.baseVersion).toBe(5)
  })
})

describe('editorReducer — modèle réutilisable (prompt MCP, SPEC §8.5)', () => {
  it('un nouveau contexte n’est pas exposé ; la case le marque et rend le brouillon modifié', () => {
    const initial = newEditorState('Brice', 'Checklist de revue')
    expect(initial.values.exposeAsPrompt).toBe(false)
    const exposed = reduce(initial, { type: 'expose-as-prompt', value: true })
    expect(exposed.values.exposeAsPrompt).toBe(true)
    expect(isDirty(exposed)).toBe(true)
  })

  it('un contexte existant reprend son marquage', () => {
    const state = stateFromDetail({
      context: aContext({ exposeAsPrompt: true }),
      history: [],
      collectionName: null,
    })
    expect(state.values.exposeAsPrompt).toBe(true)
  })
})

describe('editorSnapshot — données affichées par l’éditeur (bandeau « modifié ailleurs »)', () => {
  const detailOf = (overrides: Partial<Context> = {}) => ({
    context: aContext(overrides),
    history: [],
    collectionName: null,
  })

  it('identique pour deux détails égaux', () => {
    expect(editorSnapshot(detailOf())).toBe(editorSnapshot(detailOf()))
  })

  it('ne dépend pas de l’ordre des clés de la portée', () => {
    expect(editorSnapshot(detailOf({ scope: { team: 'allovoisins', kind: 'team' } }))).toBe(
      editorSnapshot(detailOf()),
    )
  })

  it('change si un tag est renommé', () => {
    expect(editorSnapshot(detailOf({ tags: ['nuxt-4'] }))).not.toBe(editorSnapshot(detailOf()))
  })

  it('change si la collection change', () => {
    expect(editorSnapshot(detailOf({ collectionId: 'vue' }))).not.toBe(editorSnapshot(detailOf()))
  })

  it('change si la version publiée change', () => {
    expect(editorSnapshot(detailOf({ publishedVersion: aVersion({ number: 2 }) }))).not.toBe(
      editorSnapshot(detailOf()),
    )
  })
})
