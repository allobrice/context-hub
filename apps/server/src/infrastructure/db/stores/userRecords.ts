/** Noms affichés des utilisateurs (`users.name`), joints à la lecture par les stores. */
import { eq, inArray } from 'drizzle-orm'

import type { Db } from '../connection.ts'
import { users } from '../schema.ts'

/** Noms par identifiant ; les identifiants null ou inconnus sont ignorés. */
export async function userNamesIn(
  db: Db,
  ids: readonly (string | null)[],
): Promise<ReadonlyMap<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))]
  if (wanted.length === 0) return new Map()
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, wanted))
  return new Map(rows.map((row) => [row.id, row.name]))
}

/** Nom d'un utilisateur, ou null s'il n'existe pas. */
export async function userNameIn(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId))
  return row?.name ?? null
}
