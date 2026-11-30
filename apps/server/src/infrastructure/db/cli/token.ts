/**
 * `pnpm --filter @context-hub/server db:token [--user <id>] [--label <libellé>]` : émet un NOUVEAU
 * jeton d'API pour un utilisateur d'une base existante, sans toucher aux données ni aux autres
 * jetons. Le jeton n'est affiché qu'une fois (seul son hash est stocké).
 */
import { parseArgs } from 'node:util'

import { openDatabase } from '../connection.ts'
import { issueApiToken } from '../seed/issueApiToken.ts'
import { DEV_USER, isSeeded } from '../seed/seedDemoData.ts'
import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const DEFAULT_LABEL = 'Jeton émis par db:token'
const LABEL_MAX_LENGTH = 100

const { values } = parseArgs({
  options: {
    user: { type: 'string', default: DEV_USER.id },
    label: { type: 'string', default: DEFAULT_LABEL },
  },
})
const userId = values.user.trim()
const label = values.label.trim().slice(0, LABEL_MAX_LENGTH) || DEFAULT_LABEL

const url = databaseUrl()
const { db, close } = await openDatabase(url)
try {
  if (!(await isSeeded(db))) {
    console.error(
      `La base ${describeDatabase(url)} est vide : lancer d’abord db:init (ou db:seed).`,
    )
    process.exitCode = 1
  } else {
    const issued = await issueApiToken(db, { userId, label, now: new Date() })
    if (issued === null) {
      console.error(`Utilisateur « ${userId} » inconnu dans ${describeDatabase(url)}.`)
      process.exitCode = 1
    } else {
      console.info(`Nouveau jeton pour « ${userId} » (affiché une seule fois, non récupérable) :`)
      console.info(`\n  ${issued.token}\n`)
      console.info(
        'À placer dans .env (CONTEXT_HUB_DEV_TOKEN, puis relancer l’UI) et dans CONTEXT_HUB_TOKEN.',
      )
      console.info('Les jetons déjà émis restent valides.')
    }
  }
} finally {
  await close()
}
