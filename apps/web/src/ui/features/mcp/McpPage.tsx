import { McpConfigBlock } from './McpConfigBlock.tsx'
import styles from './McpPage.module.scss'
import { TokensPanel } from './TokensPanel.tsx'

/** « Connexion MCP » (décision phase 0) : la configuration du Détail, sans contexte particulier. */
export function McpPage() {
  return (
    <>
      <title>Connexion MCP · Mnémosyne</title>
      <header className={styles.header}>
        <h1 className={styles.title}>Connexion MCP</h1>
        <span className={styles.subtitle}>Brancher Claude Code sur le serveur Mnémosyne</span>
      </header>
      <div className={styles.content}>
        <section aria-labelledby="mcp-steps-title">
          <h2 id="mcp-steps-title" className="visually-hidden">
            Mise en route
          </h2>
          <ol className={styles.steps}>
            <li>
              Créez un jeton ci-dessous et exportez-le dans{' '}
              <span className={styles.mono}>MNEMO_TOKEN</span> (jamais dans un fichier versionné).
            </li>
            <li>
              Ajoutez le serveur avec la commande CLI, ou versionnez le fichier .mcp.json dans le
              repo (bloc «&nbsp;Connecter le serveur&nbsp;», plus bas).
            </li>
            <li>
              Dans une session, mentionnez un contexte avec{' '}
              <span className={styles.mono}>@mnemo:context://…</span> ou laissez Claude le chercher.
            </li>
          </ol>
        </section>
        <TokensPanel />
        <section className={styles.panel}>
          <McpConfigBlock headingLevel={2} />
        </section>
      </div>
    </>
  )
}
