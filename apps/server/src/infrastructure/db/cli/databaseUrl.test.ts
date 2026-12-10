import { describe, expect, it } from 'vitest'

import { databaseUrl, describeDatabase } from './databaseUrl.ts'

const read = (path: string): string => {
  if (path === '/run/secrets/db') return 's3cret\n'
  throw new Error(`ENOENT: ${path}`)
}

describe('databaseUrl (scripts db:*)', () => {
  it('lit DATABASE_URL telle quelle sans fichier de mot de passe', () => {
    expect(databaseUrl({ DATABASE_URL: ' postgres://u:p@h/db ' }, read)).toBe('postgres://u:p@h/db')
  })

  it('complète le mot de passe depuis CONTEXT_HUB_DATABASE_PASSWORD_FILE', () => {
    const url = databaseUrl(
      {
        DATABASE_URL: 'postgres://context_hub@db:5432/context_hub',
        CONTEXT_HUB_DATABASE_PASSWORD_FILE: '/run/secrets/db',
      },
      read,
    )
    expect(new URL(url).password).toBe('s3cret')
    expect(describeDatabase(url)).toBe('postgres://db:5432/context_hub')
  })

  it('échoue clairement sans URL ou sans fichier lisible', () => {
    expect(() => databaseUrl({}, read)).toThrow('DATABASE_URL manquante')
    expect(() =>
      databaseUrl(
        { DATABASE_URL: 'postgres://u@h/db', CONTEXT_HUB_DATABASE_PASSWORD_FILE: '/absent' },
        read,
      ),
    ).toThrow('fichier illisible (/absent)')
  })
})
