/**
 * `pnpm --filter @context-hub/server db:init` : migre puis prépare une base VIDE, sans données de
 * démo (utilisateur de dev, son jeton, collection système), et affiche une seule fois le jeton.
 * Pour la démo des maquettes (42 contextes), utiliser `db:seed`.
 */
import { openDatabase } from '../connection.ts'
import { DEV_USER, isSeeded, seedEmptyWorkspace } from '../seed/seedDemoData.ts'
import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const url = databaseUrl()
const { db, close } = await openDatabase(url)
try {
  if (await isSeeded(db)) {
    console.error(
      `La base ${describeDatabase(url)} contient déjà des données : initialisation ignorée.`,
    )
    console.error('Utiliser une base vide pour repartir de zéro.')
    process.exitCode = 1
  } else {
    const { token } = await seedEmptyWorkspace(db, { now: new Date() })
    console.info(`Base vide initialisée : ${describeDatabase(url)}`)
    console.info(`Jeton de dev pour « ${DEV_USER.id} » (affiché une seule fois, non récupérable) :`)
    console.info(`\n  ${token}\n`)
    console.info(
      'Jeton d’agent (sessions Claude Code) : à placer dans CONTEXT_HUB_TOKEN. L’UI, elle, demande une connexion.',
    )
  }
} finally {
  await close()
}
