/**
 * `pnpm --filter @context-hub/server db:import-sqlite -- --from <fichier.db> [--dry-run] [--force]
 * [--backup-dir <dossier>]` : importe une base SQLite de Context Hub dans la base Postgres de
 * `DATABASE_URL`, en une transaction vérifiée (voir `import/importSqlite.ts`). Le fichier SQLite n'est
 * jamais modifié ; une sauvegarde horodatée est faite avant tout (`--backup-dir`, défaut : à côté).
 *
 * Lancé depuis l'hôte (better-sqlite3 n'est pas dans l'image de prod), vers le Postgres du compose.
 */
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { openDatabase } from '../connection.ts'
import { importSqlite, type ImportReport } from '../import/importSqlite.ts'
import { sameSource } from '../import/sqliteSource.ts'
import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const { values } = parseArgs({
  // `pnpm … db:import-sqlite -- --from x` transmet le `--` tel quel.
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    from: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'backup-dir': { type: 'string' },
  },
})

if (values.from === undefined) {
  console.error(
    'Usage : db:import-sqlite -- --from <fichier.db> [--dry-run] [--force] [--backup-dir <dossier>]',
  )
  process.exit(2)
}

// Chemins relatifs au dossier d'où la commande a été lancée (pnpm exécute le script dans apps/server).
const base = process.env.INIT_CWD ?? process.cwd()
const from = resolve(base, values.from)
const backupDir = resolve(base, values['backup-dir'] ?? dirname(from))

function printReport(report: ImportReport): void {
  console.info('')
  console.info(
    `${'table'.padEnd(28)}${'SQLite'.padStart(8)}${'Postgres'.padStart(10)}  empreinte (sha-256)`,
  )
  for (const table of report.tables) {
    const status = table.identical ? 'identique' : 'DIFFÉRENTE'
    console.info(
      `${table.name.padEnd(28)}${String(table.source.count).padStart(8)}${String(table.target.count).padStart(10)}  ${status} ${table.target.sha256.slice(0, 16)}`,
    )
  }
  console.info('')
  console.info(
    `Index plein texte : ${String(report.search.indexed)} document(s) pour ${String(report.search.contexts)} contexte(s)`,
  )
  const intact = sameSource(report.sourceBefore, report.sourceAfter)
  console.info(`Fichier source : ${intact ? 'inchangé' : 'MODIFIÉ PENDANT L’IMPORT'}`)
  console.info(`  sha-256 avant : ${report.sourceBefore.file}`)
  console.info(`  sha-256 après : ${report.sourceAfter.file}`)
  console.info(
    `  journal WAL   : ${report.sourceBefore.wal === report.sourceAfter.wal ? 'inchangé' : 'MODIFIÉ'}`,
  )
}

const url = databaseUrl()
const { db, close } = await openDatabase(url)
try {
  console.info(
    `Import de ${from} vers ${describeDatabase(url)}${values['dry-run'] ? ' (dry-run)' : ''}`,
  )
  const report = await importSqlite(db, {
    from,
    backupDir,
    dryRun: values['dry-run'],
    force: values.force,
    now: new Date(),
    onBackup: (path) => {
      console.info(`Sauvegarde de la source (API backup) : ${path}`)
    },
  })
  printReport(report)
  switch (report.outcome) {
    case 'committed':
      console.info('Vérification 100 % identique : import validé (COMMIT).')
      break
    case 'dry-run':
      console.info('Vérification 100 % identique. Dry-run : rien n’a été écrit (ROLLBACK).')
      break
    case 'mismatch':
      console.error('Écart détecté : import annulé (ROLLBACK), la base Postgres est inchangée.')
      process.exitCode = 1
      break
  }
  if (!sameSource(report.sourceBefore, report.sourceAfter)) process.exitCode = 1
} catch (error) {
  console.error(
    `Import annulé, rien n’a été écrit : ${error instanceof Error ? error.message : 'erreur inconnue'}`,
  )
  process.exitCode = 1
} finally {
  await close()
}
