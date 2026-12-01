/** Arrêt du serveur HTTP : laisse les requêtes en cours se terminer, puis coupe ce qui reste. */

export interface ClosableServer {
  close(callback: () => void): unknown
  closeIdleConnections?(): void
  closeAllConnections?(): void
}

/**
 * Cesse d'accepter des connexions, ferme les connexions inactives (keep-alive) et attend la fin des
 * requêtes en cours. Passé `graceMs`, les connexions restantes sont coupées (repli).
 */
export function closeHttpServer(server: ClosableServer, graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    const fallback = setTimeout(() => server.closeAllConnections?.(), graceMs)
    server.close(() => {
      clearTimeout(fallback)
      resolve()
    })
    server.closeIdleConnections?.()
  })
}
