-- Recherche plein texte (SPEC §2) : tsvector + GIN, config `simple` + `unaccent`.
--
-- Deux vecteurs par contexte, alimentés par le code applicatif dans la transaction de chaque écriture
-- (`search/PgSearchIndex.ts`) :
-- - `library_tsv` : texte courant (brouillon compris) et texte publié, pour la Bibliothèque de l'UI ;
-- - `published_tsv` : texte PUBLIÉ seulement, pour MCP : un terme de brouillon n'y entre jamais.
-- Pas de colonne générée : `unaccent` n'est pas IMMUTABLE.
CREATE EXTENSION IF NOT EXISTS unaccent;
--> statement-breakpoint
CREATE TABLE "context_search" (
	"context_id" text PRIMARY KEY NOT NULL REFERENCES "contexts"("id"),
	"library_tsv" tsvector NOT NULL,
	"published_tsv" tsvector NOT NULL
);
--> statement-breakpoint
CREATE INDEX "context_search_library_idx" ON "context_search" USING gin ("library_tsv");
--> statement-breakpoint
CREATE INDEX "context_search_published_idx" ON "context_search" USING gin ("published_tsv");
