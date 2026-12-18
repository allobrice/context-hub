import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import type { Cipher } from '../../application/ports/Cipher.ts'

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
/** Préfixe de version : permet de changer d'algorithme ou de clé sans ambiguïté. */
const VERSION = 'v1'

/** Découpe `v1.<iv>.<tag>.<chiffré>`. @throws Error si le format n'est pas reconnu */
function parts(ciphertext: string): { iv: string; tag: string; body: string } {
  const [version, iv, tag, body, ...rest] = ciphertext.split('.')
  if (
    version !== VERSION ||
    iv === undefined ||
    tag === undefined ||
    body === undefined ||
    rest.length > 0
  ) {
    throw new Error('Secret chiffré illisible')
  }
  return { iv, tag, body }
}

/**
 * AES-256-GCM (chiffrement authentifié). Format : `v1.<iv>.<tag>.<chiffré>`, en base64url. La clé
 * (32 octets) vient de la configuration, jamais de la base : un dump seul ne livre aucun secret.
 *
 * Rotation : `previousKeys` déchiffrent encore ce qui a été chiffré avant le changement de clé ;
 * seule la clé courante chiffre. Le tag GCM authentifie : une mauvaise clé échoue, jamais ne
 * déchiffre de travers.
 */
export class AesGcmCipher implements Cipher {
  private readonly key: Buffer
  private readonly previousKeys: readonly Buffer[]

  constructor(key: Buffer, previousKeys: readonly Buffer[] = []) {
    for (const candidate of [key, ...previousKeys]) {
      if (candidate.length !== KEY_BYTES)
        throw new Error(`Clé de chiffrement : ${KEY_BYTES} octets attendus`)
    }
    this.key = Buffer.from(key)
    this.previousKeys = previousKeys.map((previous) => Buffer.from(previous))
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(ALGORITHM, this.key, iv)
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return [VERSION, iv, cipher.getAuthTag(), body]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.')
  }

  decrypt(ciphertext: string): string {
    const { iv, tag, body } = parts(ciphertext)
    for (const key of [this.key, ...this.previousKeys]) {
      const plaintext = this.tryDecrypt(key, iv, tag, body)
      if (plaintext !== null) return plaintext
    }
    throw new Error('Secret chiffré illisible : aucune clé ne convient')
  }

  isCurrent(ciphertext: string): boolean {
    try {
      const { iv, tag, body } = parts(ciphertext)
      return this.tryDecrypt(this.key, iv, tag, body) !== null
    } catch {
      return false
    }
  }

  private tryDecrypt(key: Buffer, iv: string, tag: string, body: string): string | null {
    try {
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'), {
        authTagLength: TAG_BYTES,
      })
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      return Buffer.concat([
        decipher.update(Buffer.from(body, 'base64url')),
        decipher.final(),
      ]).toString('utf8')
    } catch {
      return null
    }
  }
}
