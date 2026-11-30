import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createPgliteDatabase, type PgliteDatabase } from '../../../test/pgliteDatabase.ts'
import { contexts, users } from '../pg/schema.ts'
import { indexableText, PgSearchIndex, searchTerms } from './PgSearchIndex.ts'

describe('searchTerms', () => {
  it('cherche chaque mot sans casse ni accents', () => {
    expect(searchTerms('Écrire  Tests')).toEqual(['ecrire', 'tests'])
  })

  it('ne garde que des lettres et des chiffres : aucun opérateur tsquery ne survit', () => {
    expect(searchTerms(`draft_content:secret OR "x & !y | z:* <-> 'q'`)).toEqual([
      'draft',
      'content',
      'secret',
      'or',
      'x',
      'y',
      'z',
      'q',
    ])
  })

  it('ignore une recherche sans mot', () => {
    expect(searchTerms('  -- * ')).toEqual([])
  })
})

describe('indexableText', () => {
  it('sépare les mots comme le tokenizer unicode61 (chemins, URL, ponctuation)', () => {
    expect(indexableText('nuxt.config.ts, https://a.b/c')).toBe('nuxt config ts https a b c')
  })
})

describe('PgSearchIndex', () => {
  const index = new PgSearchIndex()
  let database: PgliteDatabase

  async function insertContext(id: string): Promise<void> {
    await database.db.insert(contexts).values({
      id,
      slug: id,
      title: id,
      titleSortKey: id,
      description: '',
      scopeKind: 'team',
      scopeValue: 'all',
      status: 'draft',
      authorId: 'brice',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
  }

  beforeEach(async () => {
    database = await createPgliteDatabase()
    await database.db.insert(users).values({ id: 'brice', name: 'Brice' })
    await Promise.all(['ctx-a', 'ctx-b', 'ctx-c'].map(insertContext))
    await index.upsert(database.db, {
      contextId: 'ctx-a',
      currentText: 'Conventions Nuxt brouillon-confidentiel',
      publishedText: 'Conventions Nuxt nuxt.config.ts',
    })
    await index.upsert(database.db, {
      contextId: 'ctx-b',
      currentText: 'Équipe Vue jamais publiée',
      publishedText: null,
    })
  })

  afterEach(() => database.close())

  it('trouve en préfixe, tous les termes requis', async () => {
    expect(await index.match(database.db, 'nux conv', 'library')).toEqual(['ctx-a'])
    expect(await index.match(database.db, 'nuxt vue', 'library')).toEqual([])
  })

  it('ignore les accents, dans le texte comme dans la recherche', async () => {
    expect(await index.match(database.db, 'equipe', 'library')).toEqual(['ctx-b'])
    expect(await index.match(database.db, 'ÉQUIPE', 'library')).toEqual(['ctx-b'])
  })

  it('découpe les noms de fichiers en mots', async () => {
    expect(await index.match(database.db, 'config', 'published')).toEqual(['ctx-a'])
  })

  it('la portée publiée ne voit jamais un terme du brouillon', async () => {
    expect(await index.match(database.db, 'confidentiel', 'library')).toEqual(['ctx-a'])
    expect(await index.match(database.db, 'confidentiel', 'published')).toEqual([])
    expect(await index.match(database.db, 'vue', 'published')).toEqual([])
  })

  it('neutralise la syntaxe tsquery et SQL', async () => {
    for (const query of [`nuxt & !x | y:*`, `nuxt') || true --`, `' <-> '`, `\\ : * ( )`]) {
      await expect(index.match(database.db, query, 'published')).resolves.toBeInstanceOf(Array)
    }
    expect(await index.match(database.db, `nuxt') || ('vue`, 'library')).toEqual([])
  })

  it('classe par pertinence', async () => {
    await index.upsert(database.db, {
      contextId: 'ctx-c',
      currentText: 'vue vue vue composants vue',
      publishedText: 'vue vue vue composants vue',
    })
    expect(await index.match(database.db, 'vue', 'library')).toEqual(['ctx-c', 'ctx-b'])
  })

  it('remplace le document à chaque upsert', async () => {
    await index.upsert(database.db, {
      contextId: 'ctx-a',
      currentText: 'Svelte',
      publishedText: 'Svelte',
    })
    expect(await index.match(database.db, 'nuxt', 'library')).toEqual([])
    expect(await index.match(database.db, 'svelte', 'published')).toEqual(['ctx-a'])
  })

  it('sait si l’index est vide', async () => {
    expect(await index.isEmpty(database.db)).toBe(false)
    const empty = await createPgliteDatabase()
    expect(await index.isEmpty(empty.db)).toBe(true)
    await empty.close()
  })
})
