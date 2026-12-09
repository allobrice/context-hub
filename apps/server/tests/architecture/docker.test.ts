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

  it('le serveur laisse à Docker plus de temps que SHUTDOWN_GRACE_MS avant SIGKILL', () => {
    const grace = /SHUTDOWN_GRACE_MS\s*=\s*([\d_]+)/.exec(read('apps/server/src/main.ts'))?.[1]
    const stop = /^ {4}stop_grace_period: (\d+)s$/m.exec(read('docker-compose.yml'))?.[1]
    expect(grace).toBeDefined()
    expect(Number(stop) * 1_000).toBeGreaterThan(Number(grace?.replaceAll('_', '')))
  })

  it('le proxy de l’UI n’injecte aucun jeton (session cookie du navigateur)', () => {
    expect(read('apps/web/Caddyfile')).not.toMatch(/header_up\s+Authorization/)
    expect(read('apps/web/vite.config.ts')).not.toContain('Authorization')
    expect(read('docker-compose.yml')).not.toContain('CONTEXT_HUB_DEV_TOKEN')
  })

  it('le proxy de l’UI ne relaie jamais /mcp', () => {
    const caddyfile = read('apps/web/Caddyfile')
    expect(caddyfile).toContain('handle /api/*')
    expect(caddyfile).not.toMatch(/handle\s+\/mcp/)
  })

  it('le proxy de l’UI relaie /api/events sans compression ni tampon', () => {
    const caddyfile = read('apps/web/Caddyfile')
    const events = caddyfile.indexOf('handle /api/events {')
    const api = caddyfile.indexOf('handle /api/* {')
    expect(events).toBeGreaterThan(-1)
    expect(events).toBeLessThan(api)
    const block = caddyfile.slice(events, api)
    expect(block).toContain('reverse_proxy server:8787')
    expect(block).toContain('flush_interval -1')
    expect(block).not.toMatch(/\bencode\b/)
    // la compression n'est plus globale : seuls les autres handle la posent
    const site = caddyfile.slice(caddyfile.indexOf(':8080 {'), events)
    expect(site).not.toMatch(/^\s*encode\b/m)
    expect(caddyfile.slice(api).match(/encode zstd gzip/g)).toHaveLength(2)
  })
})
