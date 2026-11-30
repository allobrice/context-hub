/**
 * `pnpm --filter @context-hub/server openapi:export` : écrit le contrat OpenAPI dans
 * `apps/server/openapi.json`, source des types générés du front (sans démarrer le serveur).
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import { systemClock } from '../application/ports/Clock.ts'
import { composeServer } from '../composition.ts'
import * as schema from '../infrastructure/db/schema.ts'
import { consoleLogger } from '../infrastructure/logging/jsonLogger.ts'
import { OPENAPI_DOCUMENT } from '../interfaces/http/app.ts'

const OUTPUT = fileURLToPath(new URL('../../openapi.json', import.meta.url))

// Le contrat ne dépend pas des données : aucune requête n'est émise, le pool ne se connecte jamais.
const pool = new pg.Pool()
try {
  const { app } = composeServer(drizzle({ client: pool, schema }), {
    clock: systemClock,
    logger: consoleLogger,
    webOrigin: 'http://localhost',
    workspaceName: 'export',
    allowedHosts: ['localhost'],
  })
  const document = app.getOpenAPI31Document(OPENAPI_DOCUMENT)
  writeFileSync(OUTPUT, `${JSON.stringify(document, null, 2)}\n`)
  console.info(`Contrat OpenAPI écrit : ${OUTPUT}`)
} finally {
  await pool.end()
}
