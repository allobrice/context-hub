import { fileURLToPath } from 'node:url'

/** Migrations Drizzle Postgres : baseline générée, puis migrations custom (plein texte, triggers). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../../drizzle-pg', import.meta.url))
