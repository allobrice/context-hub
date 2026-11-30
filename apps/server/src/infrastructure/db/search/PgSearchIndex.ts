import { sql, type SQL } from 'drizzle-orm'
import { customType, pgTable, text } from 'drizzle-orm/pg-core'

import { queryTerms } from '@context-hub/domain/library/criteria.ts'

import type { Db } from '../connection.ts'
import type { ContextSearchIndex, SearchDocument, SearchScope } from './ContextSearchIndex.ts'

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

/**
 * Index plein texte (migration custom `search`). Déclaré ici plutôt que dans le schéma : c'est un
 * détail du moteur, écrit et lu seulement par cette classe.
 */
const contextSearch = pgTable('context_search', {
  contextId: text('context_id').primaryKey(),
  libraryTsv: tsvector('library_tsv').notNull(),
  publishedTsv: tsvector('published_tsv').notNull(),
})

const NON_WORD = /[^\p{L}\p{N}]+/gu

/**
 * Texte réduit à ses mots (lettres et chiffres), comme le tokenizer `unicode61` de FTS5 : le parser
 * Postgres reconnaîtrait sinon `nuxt.config.ts` ou une URL comme un seul lexème.
 */
export function indexableText(text: string): string {
  return text.replaceAll(NON_WORD, ' ').trim()
}

/**
 * Termes recherchés : ceux du domaine (sans casse ni accents), découpés en mots. Ne contiennent que
 * des lettres et des chiffres : aucun opérateur `tsquery` (`&`, `|`, `!`, `<->`, `:`) ne survit.
 */
export function searchTerms(query: string): string[] {
  return queryTerms(query).flatMap((term) => term.split(NON_WORD).filter((word) => word !== ''))
}

/**
 * Requête : chaque terme en préfixe (`:*`), tous requis (`&&`). Chaque terme est un PARAMÈTRE, de
 * plus cité par `quote_literal` : jamais concaténé au SQL ni interprété comme syntaxe `tsquery`.
 */
function prefixQuery(terms: readonly string[]): SQL {
  return sql.join(
    terms.map((term) => sql`to_tsquery('simple', quote_literal(unaccent(${term})) || ':*')`),
    sql` && `,
  )
}

function vector(text: string): SQL {
  return sql`to_tsvector('simple', unaccent(${indexableText(text)}))`
}

/**
 * Recherche Postgres : tsvector + GIN, config `simple` + `unaccent`, tri par `ts_rank`.
 * - `library` interroge le texte courant et publié (comme une recherche FTS5 sans colonne) ;
 * - `published` n'interroge que le texte publié : un terme présent seulement dans un brouillon
 *   (contenu, titre, description, tags) ne remonte jamais.
 */
export class PgSearchIndex implements ContextSearchIndex {
  async upsert(db: Db, document: SearchDocument): Promise<void> {
    const publishedText = document.publishedText ?? ''
    const values = {
      libraryTsv: vector(`${document.currentText} ${publishedText}`),
      publishedTsv: vector(publishedText),
    }
    await db
      .insert(contextSearch)
      .values({ contextId: document.contextId, ...values })
      .onConflictDoUpdate({ target: contextSearch.contextId, set: values })
  }

  async isEmpty(db: Db): Promise<boolean> {
    const rows = await db
      .select({ contextId: contextSearch.contextId })
      .from(contextSearch)
      .limit(1)
    return rows.length === 0
  }

  async match(db: Db, query: string, scope: SearchScope): Promise<string[]> {
    const terms = searchTerms(query)
    if (terms.length === 0) return []
    const column = scope === 'published' ? contextSearch.publishedTsv : contextSearch.libraryTsv
    const tsquery = prefixQuery(terms)
    const rows = await db
      .select({ contextId: contextSearch.contextId })
      .from(contextSearch)
      .where(sql`${column} @@ (${tsquery})`)
      .orderBy(sql`ts_rank(${column}, (${tsquery})) desc`, contextSearch.contextId)
    return rows.map((row) => row.contextId)
  }
}
