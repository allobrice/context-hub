import { configDefaults, defineConfig } from 'vitest/config'

/** Tests sur un vrai Postgres (Testcontainers ou `TEST_DATABASE_URL`) : concurrence, import. */
const POSTGRES_TESTS = ['src/**/*.concurrency.test.ts', 'src/**/*.postgres.test.ts']

export default defineConfig({
  test: {
    environment: 'node',
    restoreMocks: true,
    env: { TZ: 'Europe/Paris' },
    // Le premier démarrage de PGlite (WASM) d'un worker, ou d'un conteneur Postgres, peut prendre
    // plus de 10 s quand tous les workers démarrent en même temps : il a lieu dans un hook.
    hookTimeout: 60_000,
    // PGlite exécute le SQL en WASM, sur un seul fil par worker : un test de 1 s seul (50 écritures
    // concurrentes via MCP) peut en prendre plus de 5 quand toute la suite tourne en parallèle.
    testTimeout: 15_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...POSTGRES_TESTS],
          globalSetup: ['src/test/pgliteGlobalSetup.ts'],
          // Une instance PGlite (WASM, plusieurs centaines de Mo) par worker : la moitié des cœurs
          // suffit, et la mémoire d'un poste de dev (ou d'une VM WSL) n'est pas saturée.
          maxWorkers: '50%',
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'postgres',
          include: POSTGRES_TESTS,
          globalSetup: ['src/test/postgresGlobalSetup.ts'],
          // APRÈS `unit`, un fichier à la fois : chaque test lance jusqu'à 50 workers avec leur
          // propre connexion, qui doivent partir ensemble sur un CPU libre.
          sequence: { groupOrder: 1 },
          fileParallelism: false,
        },
      },
    ],
  },
})
