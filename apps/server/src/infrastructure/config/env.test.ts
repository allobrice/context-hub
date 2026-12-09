import { describe, expect, it } from 'vitest'

import { readServerConfig } from './env.ts'

const BASE = { DATABASE_URL: 'postgres://u:p@localhost:5432/db' }
const KEY = Buffer.alloc(32, 3).toString('base64')
const GITHUB = {
  CONTEXT_HUB_GITHUB_CLIENT_ID: 'Iv1.x',
  CONTEXT_HUB_GITHUB_CLIENT_SECRET: 'secret',
  CONTEXT_HUB_GITHUB_ORG: 'AlloVoisins',
  CONTEXT_HUB_ENCRYPTION_KEY: KEY,
}

describe('readServerConfig : connexion de l’UI', () => {
  it('sans GitHub ni connexion de dev par défaut', () => {
    expect(readServerConfig(BASE)).toMatchObject({
      github: null,
      devLogin: false,
      encryptionKey: null,
    })
  })

  it('lit la GitHub App, la team facultative et les liens de comptes', () => {
    const config = readServerConfig({
      ...BASE,
      ...GITHUB,
      CONTEXT_HUB_GITHUB_TEAM: 'dev',
      CONTEXT_HUB_GITHUB_LINKS: 'brice=AlloBrice, camille=cam-dev',
    })
    expect(config.github).toEqual({
      clientId: 'Iv1.x',
      clientSecret: 'secret',
      org: 'AlloVoisins',
      team: 'dev',
      webUrl: 'https://github.com',
      apiUrl: 'https://api.github.com',
    })
    expect([...config.githubLinks]).toEqual([
      ['allobrice', 'brice'],
      ['cam-dev', 'camille'],
    ])
    expect(config.encryptionKey?.length).toBe(32)
  })

  it('exige les variables GitHub ensemble, avec la clé de chiffrement', () => {
    expect(() => readServerConfig({ ...BASE, CONTEXT_HUB_GITHUB_CLIENT_ID: 'Iv1.x' })).toThrow(
      'vont ensemble',
    )
    expect(() => readServerConfig({ ...BASE, ...GITHUB, CONTEXT_HUB_ENCRYPTION_KEY: '' })).toThrow(
      'vont ensemble',
    )
  })

  it('refuse une clé de chiffrement qui ne fait pas 32 octets', () => {
    expect(() =>
      readServerConfig({
        ...BASE,
        ...GITHUB,
        CONTEXT_HUB_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64'),
      }),
    ).toThrow('32 octets')
  })

  it('refuse un lien mal formé', () => {
    expect(() => readServerConfig({ ...BASE, CONTEXT_HUB_GITHUB_LINKS: 'brice' })).toThrow(
      'identifiant=login',
    )
  })

  it('n’autorise la connexion de dev qu’avec un front en http loopback', () => {
    expect(readServerConfig({ ...BASE, CONTEXT_HUB_AUTH_DEV_LOGIN: '1' }).devLogin).toBe(true)
    for (const origin of ['https://localhost:5173', 'http://hub.allovoisins.com']) {
      expect(() =>
        readServerConfig({
          ...BASE,
          CONTEXT_HUB_AUTH_DEV_LOGIN: '1',
          CONTEXT_HUB_WEB_ORIGIN: origin,
        }),
      ).toThrow('réservé au dev')
    }
  })
})

describe('readServerConfig : déploiement', () => {
  it('en local : hôtes loopback par défaut', () => {
    expect(readServerConfig(BASE).allowedHosts).toEqual(['localhost', '127.0.0.1', '[::1]'])
  })

  it('déployé : l’hôte du front seul, en HTTPS', () => {
    const config = readServerConfig({
      ...BASE,
      CONTEXT_HUB_WEB_ORIGIN: 'https://mnemosyne.allovoisins.com',
    })
    expect(config.allowedHosts).toEqual(['mnemosyne.allovoisins.com'])
    expect(config.webOrigin).toBe('https://mnemosyne.allovoisins.com')
  })

  it('refuse un front en http hors de la machine locale', () => {
    expect(() =>
      readServerConfig({ ...BASE, CONTEXT_HUB_WEB_ORIGIN: 'http://mnemosyne.allovoisins.com' }),
    ).toThrow('HTTPS obligatoire')
  })

  it('hôtes explicites : en minuscules, et doivent inclure celui du front', () => {
    const origin = { CONTEXT_HUB_WEB_ORIGIN: 'https://mnemosyne.allovoisins.com' }
    expect(
      readServerConfig({
        ...BASE,
        ...origin,
        CONTEXT_HUB_ALLOWED_HOSTS: 'Mnemosyne.AlloVoisins.com, hub.internal',
      }).allowedHosts,
    ).toEqual(['mnemosyne.allovoisins.com', 'hub.internal'])
    expect(() =>
      readServerConfig({ ...BASE, ...origin, CONTEXT_HUB_ALLOWED_HOSTS: 'localhost' }),
    ).toThrow('doit contenir mnemosyne.allovoisins.com')
  })
})
