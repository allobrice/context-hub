import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    globalSetup: ['src/test/pgliteGlobalSetup.ts'],
    // Le premier démarrage de PGlite (WASM) d'un worker peut prendre plus de 10 s quand tous les
    // workers démarrent en même temps : il a lieu dans un `beforeEach`.
    hookTimeout: 60_000,
    restoreMocks: true,
    env: { TZ: 'Europe/Paris' },
  },
})
