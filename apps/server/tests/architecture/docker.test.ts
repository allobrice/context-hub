/**
 * Garde-fous de la conteneurisation : aucune donnée ni aucun secret dans les images, des images qui
 * tournent sans root et se déclarent saines, et rien de publié au-delà de 127.0.0.1.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const REPO = join(import.meta.dirname, '../../../..')
const read = (path: string) => readFileSync(join(REPO, path), 'utf8')

describe('conteneurisation', () => {
  it('.dockerignore exclut données, bases, secrets, dépendances et design-kit', () => {
    const ignored = read('.dockerignore').split('\n')
    for (const pattern of [
      '**/data',
      '**/*.db',
      '**/*.db-*',
      '**/.env',
      '**/.env.*',
      '**/node_modules',
      'design-kit',
    ]) {
      expect(ignored, pattern).toContain(pattern)
    }
  })

  it.each(['apps/server/Dockerfile', 'apps/web/Dockerfile'])(
    '%s : image finale non-root, avec HEALTHCHECK',
    (path) => {
      const finalStage =
        read(path)
          .split(/^FROM /m)
          .at(-1) ?? ''
      expect(finalStage).toMatch(/^USER (?!root\b)\S+/m)
      expect(finalStage).toMatch(/^HEALTHCHECK /m)
    },
  )

  it('le serveur tourne sur le Node épinglé par Volta et .nvmrc', () => {
    const nvmrc = read('.nvmrc').trim()
    expect(read('apps/server/Dockerfile')).toContain(`ARG NODE_VERSION=${nvmrc}`)
    expect(read('apps/web/Dockerfile')).toContain(`ARG NODE_VERSION=${nvmrc}`)
  })

  it('docker-compose.yml ne publie que sur 127.0.0.1', () => {
    const published = read('docker-compose.yml')
      .split('\n')
      .filter((line) => /^\s+- .*:\d+$/.test(line) && !line.includes('/var/lib'))
    expect(published.length).toBeGreaterThanOrEqual(3)
    for (const line of published) expect(line.trim()).toMatch(/^- 127\.0\.0\.1:/)
  })

  it('le proxy de l’UI ne relaie jamais /mcp', () => {
    const caddyfile = read('apps/web/Caddyfile')
    expect(caddyfile).toContain('handle /api/*')
    expect(caddyfile).not.toMatch(/handle\s+\/mcp/)
  })
})
