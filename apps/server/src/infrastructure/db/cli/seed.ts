/**
 * `pnpm --filter @context-hub/server db:seed` : migre puis remplit une base VIDE avec les données
 * de démo, et affiche une seule fois le jeton de dev (seul son hash est stocké).
 */
import { openDatabase } from '../connection.ts'
import { PgSearchIndex } from '../search/PgSearchIndex.ts'
import { DEV_USER, isSeeded, seedDemoData } from '../seed/seedDemoData.ts'
import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const url = databaseUrl()
const { db, close } = await openDatabase(url)
try {
  if (await isSeeded(db)) {
    console.error(`La base ${describeDatabase(url)} contient déjà des données : seed ignoré.`)
    console.error('Utiliser une base vide pour repartir des données de démo.')
    process.exitCode = 1
  } else {
    const { token } = await seedDemoData(db, { now: new Date(), searchIndex: new PgSearchIndex() })
    console.info(`Base de démo créée : ${describeDatabase(url)}`)
    console.info(`Jeton de dev pour « ${DEV_USER.id} » (affiché une seule fois, non récupérable) :`)
    console.info(`\n  ${token}\n`)
    console.info(
      'Jeton d’agent (sessions Claude Code) : à placer dans CONTEXT_HUB_TOKEN. L’UI, elle, demande une connexion.',
    )
  }
} finally {
  await close()
}
