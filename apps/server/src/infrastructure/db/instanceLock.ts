import pg from 'pg'

/** Clé du verrou consultatif qui garantit une seule instance du serveur par base. */
export const INSTANCE_LOCK_KEY = 4_242_002

export class InstanceAlreadyRunningError extends Error {
  constructor() {
    super(
      'Une autre instance du serveur Context Hub tient déjà cette base : une seule à la fois ' +
        '(état en mémoire : sessions MCP, événements, maintenance).',
    )
    this.name = 'InstanceAlreadyRunningError'
  }
}

export interface InstanceLock {
  /** Libère le verrou et ferme sa connexion (arrêt propre). */
  readonly release: () => Promise<void>
}

export interface InstanceLockOptions {
  /**
   * Connexion du verrou perdue (Postgres redémarré, coupure) : le verrou est perdu avec elle, une
   * autre instance pourrait le prendre. L'appelant doit s'arrêter.
   */
  readonly onLost: (error: Error) => void
}

/**
 * Prend le verrou d'instance unique sur une connexion dédiée, gardée ouverte tant que le serveur
 * tourne : l'état du serveur (sessions MCP, bus d'événements, boucle de maintenance) vit dans le
 * processus, deux instances sur la même base divergeraient.
 *
 * @throws InstanceAlreadyRunningError si une autre instance le tient
 */
export async function acquireInstanceLock(
  databaseUrl: string,
  { onLost }: InstanceLockOptions,
): Promise<InstanceLock> {
  const client = new pg.Client({ connectionString: databaseUrl })
  await client.connect()
  let released = false
  const lost = (error: Error) => {
    if (!released) onLost(error)
  }
  try {
    const result = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [INSTANCE_LOCK_KEY],
    )
    if (result.rows[0]?.locked !== true) throw new InstanceAlreadyRunningError()
  } catch (error) {
    released = true
    await client.end().catch(() => undefined)
    throw error
  }
  client.on('error', lost)
  client.on('end', () => {
    lost(new Error('connexion du verrou d’instance fermée'))
  })
  return {
    release: async () => {
      released = true
      await client.end().catch(() => undefined)
    },
  }
}
