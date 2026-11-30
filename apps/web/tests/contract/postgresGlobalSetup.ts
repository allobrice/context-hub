/**
 * `globalSetup` du projet `contract` : le serveur réel lancé par la suite a besoin d'un Postgres.
 * Testcontainers en démarre un (même image et même collation que `docker-compose.yml`), sauf si
 * `TEST_DATABASE_URL` désigne déjà un rôle autorisé à créer des bases.
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import type { TestProject } from 'vitest/node'

let container: StartedPostgreSqlContainer | undefined

export async function setup(project: TestProject): Promise<void> {
  const external = process.env.TEST_DATABASE_URL?.trim()
  if (external) {
    project.provide('postgresAdminUrl', external)
    return
  }
  container = await new PostgreSqlContainer('postgres:18')
    .withEnvironment({
      POSTGRES_INITDB_ARGS: '--locale-provider=builtin --builtin-locale=C.UTF-8',
    })
    .start()
  project.provide('postgresAdminUrl', container.getConnectionUri())
}

export async function teardown(): Promise<void> {
  await container?.stop()
}
