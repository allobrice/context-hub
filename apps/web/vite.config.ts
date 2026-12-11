import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { loadEnv, type ProxyOptions } from 'vite'
import { defineConfig } from 'vitest/config'

/** API Mnémosyne en dev (apps/server, `pnpm dev`). */
const DEFAULT_API_TARGET = 'http://127.0.0.1:8787'

/**
 * Proxy `/api` vers le serveur, sans rien injecter : le navigateur s'authentifie par la session
 * cookie de l'UI (même origine). `changeOrigin` ne touche que `Host` : l'en-tête `Origin` du
 * navigateur, vérifié par le serveur sur les mutations, passe tel quel.
 */
function apiProxy(env: Record<string, string>): Record<string, ProxyOptions> {
  const target = env.MNEMO_API_TARGET?.trim() ?? ''
  return {
    '/api': { target: target === '' ? DEFAULT_API_TARGET : target, changeOrigin: true },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  css: {
    preprocessorOptions: {
      // Permet `@use 'abstracts' as *;` depuis n'importe quel module SCSS.
      scss: { loadPaths: [fileURLToPath(new URL('./src/ui/styles', import.meta.url))] },
    },
  },
  server: {
    // design/ (kits de design) est une référence en lecture seule : jamais servi ni importé par l'app.
    // `deny` remplace la liste par défaut de Vite : on la reprend explicitement.
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/design/**'] },
    // '' : charge aussi les variables sans préfixe VITE_ (côté Node uniquement).
    proxy: apiProxy(loadEnv(mode, import.meta.dirname, '')),
  },
  test: {
    css: { modules: { classNameStrategy: 'non-scoped' } },
    restoreMocks: true,
    // Dates des fixtures et formats relatifs calculés en heure de Paris, comme les maquettes.
    env: { TZ: 'Europe/Paris' },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'jsdom',
          setupFiles: ['./src/test/setup.ts'],
          include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts'],
          exclude: ['tests/contract/**'],
        },
      },
      // Contrat HTTP contre un vrai serveur (processus enfants) : lancé APRÈS `unit` (script
      // `test`), pour ne pas disputer le CPU aux tests d'UI et les rendre instables.
      {
        extends: true,
        test: {
          name: 'contract',
          environment: 'node',
          include: ['tests/contract/**/*.test.ts'],
          fileParallelism: false,
          globalSetup: ['tests/contract/postgresGlobalSetup.ts'],
          // Démarrage d'un conteneur Postgres (et, la première fois, téléchargement de l'image).
          hookTimeout: 120_000,
        },
      },
    ],
  },
}))
