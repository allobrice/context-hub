/**
 * Verrous des transactions d'écriture. SQLite n'avait qu'un écrivain à la fois (transactions
 * IMMEDIATE) ; Postgres en READ COMMITTED laisse deux transactions lire le même état puis écrire
 * chacune la leur. Chaque écriture qui lit avant d'écrire (compteur, vérification optimiste,
 * chevauchement de claims, file de missions) verrouille donc ce qu'elle lit :
 * - une ligne parente : `SELECT … FOR UPDATE` (`.for('update')`), la seconde transaction attend puis
 *   relit l'état écrit par la première ;
 * - sans ligne parente naturelle (taxonomie) : un verrou consultatif de transaction.
 */
import { sql } from 'drizzle-orm'

import type { Db } from './connection.ts'

/** Clés des verrous consultatifs (`pg_advisory_xact_lock`), une par ressource sans ligne parente. */
export const ADVISORY_LOCKS = {
  /** Registre des tags et collections : renommage, fusion, suppression, positions. */
  taxonomy: 4_242_101,
} as const

/** Verrou relâché à la fin de la transaction `tx` (COMMIT ou ROLLBACK). */
export async function lockForTransaction(
  tx: Db,
  key: (typeof ADVISORY_LOCKS)[keyof typeof ADVISORY_LOCKS],
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${key})`)
}
