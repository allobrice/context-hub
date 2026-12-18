/** Chiffrement authentifié des secrets stockés en base (refresh tokens du fournisseur d'identité). */
export interface Cipher {
  encrypt(plaintext: string): string
  /** @throws Error si le message a été altéré ou chiffré avec une autre clé */
  decrypt(ciphertext: string): string
  /** Chiffré avec la clé courante (faux : ancienne clé de rotation, ou illisible) : à rechiffrer. */
  isCurrent(ciphertext: string): boolean
}
