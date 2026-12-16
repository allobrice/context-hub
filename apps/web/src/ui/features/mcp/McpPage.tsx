import { McpConfigBlock } from './McpConfigBlock.tsx'
import styles from './McpPage.module.scss'
import {
  PluginCommands,
  PluginInstall,
  PluginVariables,
  PluginWhy,
  PluginWorkerMode,
} from './PluginGuide.tsx'

/**
 * « Claude Code » (route `/mcp`) : mode d'emploi du plugin `mnemo` (pourquoi, installation,
 * commandes, mode ouvrier, variables), puis la configuration manuelle du serveur MCP en repli.
 */
export function McpPage() {
  return (
    <>
      <title>Claude Code · Mnémosyne</title>
      <header className={styles.header}>
        <h1 className={styles.title}>Claude Code</h1>
        <span className={styles.subtitle}>Brancher vos sessions sur Mnémosyne</span>
      </header>
      <div className={styles.content}>
        <PluginWhy />
        <PluginInstall />
        <PluginCommands />
        <PluginWorkerMode />
        <PluginVariables />
        <section className={styles.panel} aria-labelledby="mcp-manual-title">
          <h2 id="mcp-manual-title" className={styles.sectionTitle}>
            Sans le plugin
          </h2>
          <p className={styles.text}>
            Pour n’utiliser que les contextes et les outils MCP, sans journal synchronisé ni zones
            réservées. Retirez cette configuration si vous installez le plugin.
          </p>
          <McpConfigBlock headingLevel={3} />
          <p className={styles.text}>
            Dans une session, mentionnez un contexte avec{' '}
            <span className={styles.mono}>@mnemo:context://…</span> ou laissez Claude le chercher.
          </p>
        </section>
      </div>
    </>
  )
}
