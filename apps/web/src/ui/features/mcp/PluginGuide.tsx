import { useId, type ReactNode } from 'react'

import { useServices } from '../../app/providers/servicesContext.ts'
import { CopyField } from '../../components/CopyField/CopyField.tsx'
import { TokensPanel } from './TokensPanel.tsx'
import {
  commandUsage,
  serverUrlOf,
  PLUGIN_COMMAND_GROUPS,
  PLUGIN_COMMANDS,
  PLUGIN_ID,
  PLUGIN_MARKETPLACE,
  PLUGIN_README_URL,
  PLUGIN_VARIABLES,
} from './pluginCommands.ts'
import styles from './PluginGuide.module.scss'

function Section({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={styles.section}>
      <h2 id={headingId} className={styles.sectionTitle}>
        {title}
      </h2>
      {children}
    </section>
  )
}

export function PluginWhy() {
  return (
    <Section title="Pourquoi le plugin mnemo">
      <p className={styles.text}>
        Le serveur MCP seul donne accès aux contextes et aux outils Mnémosyne. Le plugin Claude Code{' '}
        <span className={styles.mono}>mnemo</span> déclare ce serveur et ajoute ce que le MCP ne
        peut pas faire seul :
      </p>
      <ul className={styles.list}>
        <li>
          le journal du workspace rejoint arrive dans la session à chaque prompt (décisions,
          questions, passations des autres sessions) ;
        </li>
        <li>
          une écriture dans une zone réservée par une autre session est bloquée avant d’avoir lieu ;
        </li>
        <li>
          une mission prise reste réservée tant que la session travaille, même pendant un long tour
          ;
        </li>
        <li>le mode ouvrier déroule les missions validées d’un lot avec un seul accord.</li>
      </ul>
    </Section>
  )
}

export function PluginInstall() {
  const { config } = useServices()
  const serverUrl = serverUrlOf(config.mcpUrl)
  const exports = [
    'export MNEMO_TOKEN=mnemo_…',
    ...(serverUrl === null ? [] : [`export MNEMO_URL=${serverUrl}`]),
  ].join('\n')

  return (
    <Section title="Installer">
      <ol className={styles.steps}>
        <li className={styles.step}>
          <span>
            Créez un jeton d’agent (ci-dessous). Il n’est affiché qu’une fois : gardez-le hors de
            tout fichier versionné.
          </span>
          <TokensPanel headingLevel={3} />
        </li>
        <li className={styles.step}>
          <span>
            Exportez-le dans le shell qui lance Claude Code (par exemple dans{' '}
            <span className={styles.mono}>~/.zshrc</span>)
            {serverUrl === null && (
              <>
                , avec <span className={styles.mono}>MNEMO_URL</span> si le serveur n’est pas sur{' '}
                <span className={styles.mono}>http://127.0.0.1:8787</span>
              </>
            )}{' '}
            :
          </span>
          <CopyField multiline value={exports} copyLabel="Copier les variables" />
        </li>
        <li className={styles.step}>
          <span>Dans Claude Code, ajoutez la marketplace puis installez le plugin :</span>
          <CopyField
            value={`/plugin marketplace add ${PLUGIN_MARKETPLACE}`}
            copyLabel="Copier la commande d’ajout de la marketplace"
          />
          <CopyField
            value={`/plugin install ${PLUGIN_ID}`}
            copyLabel="Copier la commande d’installation"
          />
        </li>
        <li className={styles.step}>
          <span>
            Si vous aviez déclaré le serveur à la main, retirez cette entrée : le plugin déclare le
            sien, et deux serveurs exposeraient les mêmes outils.
          </span>
          <CopyField value="claude mcp remove mnemo" copyLabel="Copier la commande de retrait" />
        </li>
        <li className={styles.step}>
          <span>
            Vérifiez : <span className={styles.mono}>/plugin</span> liste mnemo,{' '}
            <span className={styles.mono}>/mcp</span> montre le serveur connecté,{' '}
            <span className={styles.mono}>/hooks</span> montre six hooks.
          </span>
        </li>
      </ol>
      <p className={styles.help}>
        Mise à jour : <span className={styles.mono}>/plugin marketplace update mnemo</span>, puis
        relancez vos sessions (les hooks sont lus au démarrage).
      </p>
    </Section>
  )
}

export function PluginCommands() {
  return (
    <Section title="Commandes">
      <p className={styles.text}>
        Vous tapez ces commandes dans la session : Claude ne les lance jamais de lui-même. Une
        mission prise montre toujours son prompt et attend votre accord avant d’agir.
      </p>
      {PLUGIN_COMMAND_GROUPS.map(({ group, title }) => (
        <div key={group} className={styles.group}>
          <h3 className={styles.groupTitle}>{title}</h3>
          <dl className={styles.commands}>
            {PLUGIN_COMMANDS.filter((command) => command.group === group).map((command) => (
              <div key={command.name} className={styles.command}>
                <dt className={styles.mono}>{commandUsage(command)}</dt>
                <dd className={styles.commandBody}>
                  <span>{command.summary}</span>
                  <span className={styles.example}>
                    Exemple : <span className={styles.mono}>{command.example}</span>
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </Section>
  )
}

export function PluginWorkerMode() {
  return (
    <Section title="Mode ouvrier en bref">
      <ul className={styles.list}>
        <li>
          Une session mère découpe une feature en un lot de missions, que vous validez dans
          Missions. Vous pouvez aussi en créer une vous-même : « Nouvelle mission », champ « Lot » ;
          elle est prête sans validation.
        </li>
        <li>
          Dans chaque repo,{' '}
          <span className={styles.mono}>/mnemo:worker &lt;lot&gt; &lt;tag&gt;</span> vaut accord,
          pour 12 h, sur les missions validées de ce lot et de ce tag créées avant la commande.
        </li>
        <li>
          Une mission signalée suspecte, ajoutée après la commande ou dont le code a changé revient
          à l’accord par mission.
        </li>
        <li>
          <span className={styles.mono}>/loop 10m continue le lot</span> fait avancer le lot ;{' '}
          <span className={styles.mono}>/mnemo:worker stop</span> ou{' '}
          <span className={styles.mono}>/clear</span> ferme le mode.
        </li>
      </ul>
    </Section>
  )
}

export function PluginVariables() {
  return (
    <Section title="Variables">
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Variable</th>
            <th scope="col">Défaut</th>
            <th scope="col">Rôle</th>
          </tr>
        </thead>
        <tbody>
          {PLUGIN_VARIABLES.map((variable) => (
            <tr key={variable.name}>
              <th scope="row" className={styles.mono}>
                {variable.name}
              </th>
              <td>{variable.fallback}</td>
              <td>{variable.role}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <a className={styles.link} href={PLUGIN_README_URL} target="_blank" rel="noopener noreferrer">
        Détails techniques : hooks, skills, limites connues
      </a>
    </Section>
  )
}
