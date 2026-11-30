/**
 * `globalSetup` Vitest du projet `postgres` (concurrence, import) : un vrai Postgres 18, démarré par
 * Testcontainers, ou celui de `TEST_DATABASE_URL` (rôle autorisé à créer des bases, ex. le Postgres du
 * docker compose). Chaque test y crée sa propre base (`createPostgresDatabase`).
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import type { TestProject } from 'vitest/node'

/** Même image et même collation que `docker-compose.yml`. */
export const POSTGRES_IMAGE = 'postgres:18'
export const POSTGRES_INITDB_ARGS = '--locale-provider=builtin --builtin-locale=C.UTF-8'

let container: StartedPostgreSqlContainer | undefined

export async function setup(project: TestProject): Promise<void> {
  const external = process.env.TEST_DATABASE_URL?.trim()
  if (external) {
    project.provide('postgresAdminUrl', external)
    return
  }
  container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withEnvironment({ POSTGRES_INITDB_ARGS })
    .start()
  project.provide('postgresAdminUrl', container.getConnectionUri())
}

export async function teardown(): Promise<void> {
  await container?.stop()
}
