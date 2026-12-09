import { AesGcmCipher } from '../infrastructure/crypto/AesGcmCipher.ts'

/** Clé fixe, réservée aux tests. */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7)

export function testCipher(): AesGcmCipher {
  return new AesGcmCipher(TEST_ENCRYPTION_KEY)
}
