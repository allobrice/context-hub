import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import type { Cipher } from '../../application/ports/Cipher.ts'

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
/** Préfixe de version : permet de changer d'algorithme ou de clé sans ambiguïté. */
const VERSION = 'v1'

/**
 * AES-256-GCM (chiffrement authentifié). Format : `v1.<iv>.<tag>.<chiffré>`, en base64url. La clé
 * (32 octets) vient de la configuration, jamais de la base : un dump seul ne livre aucun secret.
 */
export class AesGcmCipher implements Cipher {
  private readonly key: Buffer

  constructor(key: Buffer) {
    if (key.length !== KEY_BYTES)
      throw new Error(`Clé de chiffrement : ${KEY_BYTES} octets attendus`)
    this.key = Buffer.from(key)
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
    const decipher = createDecipheriv(ALGORITHM, this.key, Buffer.from(iv, 'base64url'), {
      authTagLength: TAG_BYTES,
    })
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8')
  }
}
