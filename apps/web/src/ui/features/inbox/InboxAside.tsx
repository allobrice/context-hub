import { Link } from 'react-router'

import { paths } from '../../app/paths.ts'
import { useWorkspaceOverview } from '../../app/queries.ts'
import { CopyField } from '../../components/CopyField/CopyField.tsx'
import { Skeleton } from '../../components/Skeleton/Skeleton.tsx'
import { cx } from '../../lib/cx.ts'
import { formatDate } from '../../lib/format.ts'
import { useMissionList } from '../missions/shared/useMissions.ts'
import { useTokens } from '../mcp/useTokens.ts'
import { nextExpiringToken } from './inboxPresentation.ts'
import { TO_VALIDATE_QUERY } from './useInbox.ts'
import styles from './Inbox.module.scss'

/** Colonne « Ça avance sans toi » et « Connexion » (SPEC-UX §1) : information, aucune décision. */
export function InboxAside() {
  return (
    <aside className={styles.aside} aria-label="État des sessions et de la connexion">
      <Progress />
      <Connection />
    </aside>
  )
}

interface StatRow {
  readonly label: string
  readonly value: number | undefined
  /** Lecture en échec : « indisponible » au lieu d'un squelette sans fin. */
  readonly failed: boolean
}

function Progress() {
  // Même requête que la section « Missions à valider » : ses compteurs donnent prêtes et en cours.
  const missions = useMissionList(TO_VALIDATE_QUERY)
  const overview = useWorkspaceOverview()
  const counts = missions.data?.counts
  const rows: readonly StatRow[] = [
    {
      label: 'Missions prêtes, en attente d’une session',
      value: counts?.ready,
      failed: missions.isError,
    },
    { label: 'Missions en cours', value: counts?.in_progress, failed: missions.isError },
    {
      label: 'Workspaces ouverts',
      value: overview.data?.openWorkspaceCount,
      failed: overview.isError,
    },
  ]
  const loading = rows.some((row) => row.value === undefined && !row.failed)
  return (
    <section className={styles.asidePanel} aria-labelledby="inbox-progress">
      <h2 id="inbox-progress" className={styles.asideTitle}>
        Ça avance sans toi
      </h2>
      <dl className={styles.stats} aria-busy={loading}>
        {rows.map(({ label, value, failed }) => (
          <div key={label} className={styles.stat}>
            <dt>{label}</dt>
            <dd>
              {value ??
                (failed ? (
                  <span className={styles.unavailable}>indisponible</span>
                ) : (
                  <Skeleton width={16} height={12} />
                ))}
            </dd>
          </div>
        ))}
      </dl>
      <CopyField value="/mnemo:next" copyLabel="Copier la commande /mnemo:next" />
      <p className={styles.asideNote}>
        À lancer dans une session Claude Code pour prendre la mission prête la plus prioritaire.
      </p>
    </section>
  )
}

function Connection() {
  const overview = useWorkspaceOverview()
  const tokens = useTokens()
  const server = overview.data?.mcpServer
  const token = tokens.data === undefined ? null : nextExpiringToken(tokens.data)
  const expiresAt = token?.expiresAt ?? null
  return (
    <section className={styles.asidePanel} aria-labelledby="inbox-connection">
      <h2 id="inbox-connection" className={styles.asideTitle}>
        Connexion
      </h2>
      {server === undefined ? (
        overview.isError ? (
          <p className={styles.asideNote}>État du serveur MCP indisponible.</p>
        ) : (
          <Skeleton width="70%" height={12} />
        )
      ) : (
        <p className={styles.server}>
          <span
            className={cx(styles.dot, server.status === 'online' ? styles.online : styles.offline)}
            aria-hidden="true"
          />
          {server.status === 'online' ? 'Serveur MCP en ligne' : 'Serveur MCP hors ligne'}
        </p>
      )}
      {token !== null && expiresAt !== null && (
        <p className={styles.asideNote}>
          Jeton « {token.label} » : expire le {formatDate(expiresAt)}
        </p>
      )}
      {tokens.isError && <p className={styles.asideNote}>Échéance des jetons indisponible.</p>}
      <Link to={paths.mcp} className={styles.asideLink}>
        Gérer les jetons
      </Link>
    </section>
  )
}
