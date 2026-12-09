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

describe('readServerConfig : secrets en fichiers', () => {
  const files: Record<string, string> = {
    '/run/secrets/client_secret': 'gh-secret-from-file\n',
    '/run/secrets/key': `${KEY}\n`,
    '/run/secrets/db': 'p@ss/w:rd#1\n',
    '/run/secrets/empty': '\n',
  }
  const read = (path: string): string => {
    const content = files[path]
    if (content === undefined) throw new Error(`ENOENT: ${path}`)
    return content
  }
  const fromFiles = {
    ...BASE,
    CONTEXT_HUB_GITHUB_CLIENT_ID: 'Iv1.x',
    CONTEXT_HUB_GITHUB_CLIENT_SECRET_FILE: '/run/secrets/client_secret',
    CONTEXT_HUB_GITHUB_ORG: 'AlloVoisins',
    CONTEXT_HUB_ENCRYPTION_KEY_FILE: '/run/secrets/key',
  }

  it('lit les secrets dans leurs fichiers (fin de ligne retirée)', () => {
    const config = readServerConfig(fromFiles, read)
    expect(config.github?.clientSecret).toBe('gh-secret-from-file')
    expect(config.encryptionKey?.equals(Buffer.alloc(32, 3))).toBe(true)
  })

  it('complète DATABASE_URL par le fichier de mot de passe, caractères réservés encodés', () => {
    const config = readServerConfig(
      {
        DATABASE_URL: 'postgres://context_hub@db:5432/context_hub',
        CONTEXT_HUB_DATABASE_PASSWORD_FILE: '/run/secrets/db',
      },
      read,
    )
    const url = new URL(config.databaseUrl)
    expect(decodeURIComponent(url.password)).toBe('p@ss/w:rd#1')
    expect(url.host).toBe('db:5432')
    expect(url.pathname).toBe('/context_hub')
  })

  it('refuse les deux formes à la fois, un fichier absent ou vide, sans jamais citer un secret', () => {
    const cases: [Record<string, string>, string][] = [
      [{ ...fromFiles, CONTEXT_HUB_GITHUB_CLIENT_SECRET: 'inline-secret' }, 'un seul des deux'],
      [
        { ...fromFiles, CONTEXT_HUB_ENCRYPTION_KEY_FILE: '/run/secrets/absent' },
        'fichier illisible (/run/secrets/absent)',
      ],
      [{ ...fromFiles, CONTEXT_HUB_ENCRYPTION_KEY_FILE: '/run/secrets/empty' }, 'fichier vide'],
      [
        {
          DATABASE_URL: 'postgres://u:inline@db/x',
          CONTEXT_HUB_DATABASE_PASSWORD_FILE: '/run/secrets/db',
        },
        'porte déjà un mot de passe',
      ],
    ]
    for (const [env, message] of cases) {
      let thrown = ''
      try {
        readServerConfig(env, read)
      } catch (error) {
        thrown = error instanceof Error ? error.message : String(error)
      }
      expect(thrown).toContain(message)
      for (const secret of ['gh-secret-from-file', 'inline-secret', KEY, 'p@ss', 'inline@']) {
        expect(thrown).not.toContain(secret)
      }
    }
  })

  it('rotation de la clé : anciennes clés en lecture, jamais sans la nouvelle', () => {
    const previous = Buffer.alloc(32, 4).toString('base64')
    const config = readServerConfig(
      { ...BASE, ...GITHUB, CONTEXT_HUB_ENCRYPTION_KEY_PREVIOUS: previous },
      read,
    )
    expect(config.previousEncryptionKeys.map((key) => key[0])).toEqual([4])
    expect(() =>
      readServerConfig({ ...BASE, CONTEXT_HUB_ENCRYPTION_KEY_PREVIOUS: previous }, read),
    ).toThrow('sans CONTEXT_HUB_ENCRYPTION_KEY')
    expect(() =>
      readServerConfig({ ...BASE, ...GITHUB, CONTEXT_HUB_ENCRYPTION_KEY_PREVIOUS: 'court' }, read),
    ).toThrow('CONTEXT_HUB_ENCRYPTION_KEY_PREVIOUS : 32 octets')
  })
})
