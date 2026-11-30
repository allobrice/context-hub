/** `pnpm --filter @context-hub/server db:migrate` : applique les migrations Drizzle. */
import { openDatabase } from '../connection.ts'
import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const url = databaseUrl()
const { close } = await openDatabase(url)
await close()
console.info(`Migrations appliquées : ${describeDatabase(url)}`)
