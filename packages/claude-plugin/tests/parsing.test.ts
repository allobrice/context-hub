import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { defaultLabel, parseCommand, slugify } from '../scripts/lib/commands.mjs'
import { readConfig } from '../scripts/lib/config.mjs'
import { localRepoName, parseRemote } from '../scripts/lib/git.mjs'

describe('parseCommand', () => {
  it.each([
    ['/mnemo:join migration-auth', { kind: 'join', slug: 'migration-auth', label: null }],
    [
      '  /mnemo:join migration-auth web-1 ',
      { kind: 'join', slug: 'migration-auth', label: 'web-1' },
    ],
    [
      '/mnemo:new "Migration de l’auth"',
      { kind: 'new', title: 'Migration de l’auth', label: null },
    ],
    ['/mnemo:new « Refonte » search-1', { kind: 'new', title: 'Refonte', label: 'search-1' }],
    [
      '/mnemo:new Titre sans guillemets',
      { kind: 'new', title: 'Titre sans guillemets', label: null },
    ],
    ['/mnemo:status', { kind: 'status' }],
    ['/mnemo:leave', { kind: 'leave' }],
  ])('%j', (prompt, expected) => {
    expect(parseCommand(prompt)).toEqual(expected)
  })

  it.each([
    '/mnemo:join',
    '/mnemo:join Migration',
    '/mnemo:join migration-auth WEB 1',
    '/mnemo:join migration-auth $(whoami)',
    '/mnemo:join migration-auth web-1 extra',
    '/mnemo:new ""',
  ])('refuse %j', (prompt) => {
    expect(parseCommand(prompt)).toMatchObject({ kind: 'invalid' })
  })

  it('ignore les prompts ordinaires et les autres commandes', () => {
    expect(parseCommand('rejoins migration-auth')).toBeNull()
    expect(parseCommand('/mnemo:inconnue')).toBeNull()
    expect(parseCommand('/autre:join x')).toBeNull()
  })
})

describe('utilitaires', () => {
  it('slugify', () => {
    expect(slugify('Migration de l’auth vers les sessions Nitro')).toBe(
      'migration-de-l-auth-vers-les-sessions-nitro',
    )
    expect(slugify('***')).toBe('')
  })

  it('defaultLabel respecte le motif des labels', () => {
    expect(defaultLabel('allovoisins/front', 'BEAD11ab-7ab7')).toBe('front-bead')
    expect(defaultLabel('local/Mon Repo', '!!')).toMatch(/^[a-z0-9][a-z0-9._-]{0,31}$/)
  })

  it.each([
    ['git@github.com:allovoisins/front.git', 'allovoisins/front'],
    ['https://github.com/allovoisins/api', 'allovoisins/api'],
    ['https://github.com/allovoisins/api.git', 'allovoisins/api'],
    ['ssh://git@gitlab.example.com:2222/team/sub/repo.git', 'sub/repo'],
  ])('parseRemote %s', (url, repo) => {
    expect(parseRemote(url)).toBe(repo)
  })

  it('localRepoName', () => {
    expect(localRepoName('/home/dev/Mon Projet')).toBe('local/Mon-Projet')
  })

  it('readConfig : défauts et fail mode', () => {
    expect(readConfig({ CLAUDE_PLUGIN_DATA: '/data' })).toEqual({
      url: 'http://127.0.0.1:8787',
      token: null,
      failMode: 'open',
      repoOverride: null,
      dataDir: '/data',
    })
    expect(
      readConfig({
        MNEMO_URL: 'https://hub.example/',
        MNEMO_TOKEN: 'mnemo_x',
        MNEMO_FAIL_MODE: 'closed',
        MNEMO_REPO: 'allovoisins/front',
      }),
    ).toMatchObject({
      url: 'https://hub.example',
      token: 'mnemo_x',
      failMode: 'closed',
      repoOverride: 'allovoisins/front',
    })
  })
})

describe('parseCommand : missions', () => {
  it.each([
    ['/mnemo:next', { kind: 'next', tags: [] }],
    ['/mnemo:next perf', { kind: 'next', tags: ['perf'] }],
    ['/mnemo:next Perf a11y', { kind: 'next', tags: ['perf', 'a11y'] }],
    ['/mnemo:take perf-lcp-carrousel', { kind: 'take', slug: 'perf-lcp-carrousel' }],
    ['/mnemo:missions', { kind: 'missions' }],
  ])('%s', (prompt, expected) => {
    expect(parseCommand(prompt)).toEqual(expected)
  })

  it.each([
    '/mnemo:take',
    '/mnemo:take Perf_LCP',
    '/mnemo:take a b',
    '/mnemo:take $(whoami)',
    '/mnemo:next perf;rm',
    `/mnemo:next ${Array.from({ length: 11 }, (_, i) => `t${String(i)}`).join(' ')}`,
  ])('refuse %s', (prompt) => {
    expect(parseCommand(prompt)).toMatchObject({ kind: 'invalid' })
  })

  it('mission-create : reconnue (le hook ne fait que donner l’identité)', () => {
    expect(parseCommand('/mnemo:mission-create depuis l’audit')).toEqual({
      kind: 'mission-create',
    })
  })
})

describe('parseCommand : worker', () => {
  it.each([
    ['/mnemo:worker badge-verifie web', { kind: 'worker', batch: 'badge-verifie', tag: 'web' }],
    [
      '  /mnemo:worker audit_perf.2026-11-25 Web ',
      { kind: 'worker', batch: 'audit_perf.2026-11-25', tag: 'web' },
    ],
    ['/mnemo:worker stop', { kind: 'worker-stop' }],
    ['/mnemo:worker stop web', { kind: 'worker', batch: 'stop', tag: 'web' }],
  ])('%s', (prompt, expected) => {
    expect(parseCommand(prompt)).toEqual(expected)
  })

  it.each([
    '/mnemo:worker',
    '/mnemo:worker badge-verifie',
    '/mnemo:worker badge-verifie web ios',
    '/mnemo:worker badge;rm web',
    '/mnemo:worker badge-verifie $(whoami)',
    `/mnemo:worker ${'a'.repeat(81)} web`,
  ])('refuse %s', (prompt) => {
    expect(parseCommand(prompt)).toMatchObject({ kind: 'invalid', command: 'worker' })
  })
})

describe('/worker sans espace de noms : seul l’arrêt est reconnu', () => {
  it('/worker stop', () => {
    expect(parseCommand('/worker stop')).toEqual({ kind: 'worker-stop' })
  })

  it.each([
    '/worker badge-verifie web',
    '/worker',
    '/worker a b c',
    '/worker stop web',
    '/workers stop',
    '/next perf',
  ])('n’est pas une commande du plugin : %s', (prompt) => {
    expect(parseCommand(prompt)).toBeNull()
  })

  it('PostToolUse suit tous les outils (sans matcher), avec un délai court', () => {
    const hooks: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, '../hooks/hooks.json'), 'utf8'),
    )
    const entry = /"PostToolUse":\[(\{.*?\})\]/.exec(JSON.stringify(hooks))?.[1] ?? ''
    expect(entry).not.toContain('"matcher"')
    expect(entry).toContain('hook.mjs\\" PostToolUse')
    expect(entry).toContain('"timeout":5')
  })

  it('le matcher UserPromptExpansion n’accepte que mnemo:worker', () => {
    const hooks: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, '../hooks/hooks.json'), 'utf8'),
    )
    const matcher = /"UserPromptExpansion":\[\{"matcher":"([^"]+)"/.exec(JSON.stringify(hooks))?.[1]
    const pattern = new RegExp(matcher ?? '^$')
    expect(pattern.test('mnemo:worker')).toBe(true)
    for (const name of [
      'worker',
      '/worker',
      '/mnemo:worker',
      'worker-x',
      'autre:worker',
      'mnemo:next',
      'mnemo:workers',
    ]) {
      expect(pattern.test(name)).toBe(false)
    }
  })
})
