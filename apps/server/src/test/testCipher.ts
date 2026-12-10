import { AesGcmCipher } from '../infrastructure/crypto/AesGcmCipher.ts'

/** Clé fixe, réservée aux tests. */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7)

export function testCipher(): AesGcmCipher {
  return new AesGcmCipher(TEST_ENCRYPTION_KEY)
}

/** Chiffrement avec une clé donnée et d'anciennes clés en lecture (rotation). */
export function cipherWith(key: Buffer, previousKeys: readonly Buffer[] = []): AesGcmCipher {
  return new AesGcmCipher(key, previousKeys)
}
