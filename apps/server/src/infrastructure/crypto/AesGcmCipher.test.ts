import { describe, expect, it } from 'vitest'

import { AesGcmCipher } from './AesGcmCipher.ts'

const cipher = new AesGcmCipher(Buffer.alloc(32, 1))

describe('AesGcmCipher', () => {
  it('chiffre et déchiffre, avec un vecteur d’initialisation différent à chaque fois', () => {
    const first = cipher.encrypt('ghr_secret')
    expect(first).toMatch(/^v1\./)
    expect(first).not.toContain('ghr_secret')
    expect(cipher.encrypt('ghr_secret')).not.toBe(first)
    expect(cipher.decrypt(first)).toBe('ghr_secret')
  })

  it('refuse un message altéré ou chiffré avec une autre clé', () => {
    const sealed = cipher.encrypt('ghr_secret')
    const [version, iv, tag, body] = sealed.split('.')
    const flipped = Buffer.from(body ?? '', 'base64url')
    flipped[0] = (flipped[0] ?? 0) ^ 1
    expect(() =>
      cipher.decrypt([version, iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow()
    expect(() => new AesGcmCipher(Buffer.alloc(32, 2)).decrypt(sealed)).toThrow()
    expect(() => cipher.decrypt('v2.a.b.c')).toThrow('illisible')
  })

  it('exige une clé de 32 octets', () => {
    expect(() => new AesGcmCipher(Buffer.alloc(16))).toThrow('32 octets')
  })

  it('rotation : déchiffre avec une ancienne clé, chiffre toujours avec la nouvelle', () => {
    const oldKey = Buffer.alloc(32, 1)
    const newKey = Buffer.alloc(32, 9)
    const before = new AesGcmCipher(oldKey).encrypt('ghr_avant')
    const rotating = new AesGcmCipher(newKey, [oldKey])
    expect(rotating.decrypt(before)).toBe('ghr_avant')
    const after = rotating.encrypt('ghr_apres')
    expect(new AesGcmCipher(newKey).decrypt(after)).toBe('ghr_apres')
    expect(() => new AesGcmCipher(oldKey).decrypt(after)).toThrow('aucune clé')
    expect(() => new AesGcmCipher(newKey, [Buffer.alloc(16)])).toThrow('32 octets')
  })

  it('isCurrent : vrai pour la clé courante, faux pour une ancienne clé ou un format inconnu', () => {
    const previous = new AesGcmCipher(Buffer.alloc(32, 2))
    const rotated = new AesGcmCipher(Buffer.alloc(32, 1), [Buffer.alloc(32, 2)])
    expect(rotated.isCurrent(cipher.encrypt('x'))).toBe(true)
    const old = previous.encrypt('x')
    expect(rotated.isCurrent(old)).toBe(false)
    expect(rotated.decrypt(old)).toBe('x')
    expect(rotated.isCurrent('v2.a.b.c')).toBe(false)
  })
})
