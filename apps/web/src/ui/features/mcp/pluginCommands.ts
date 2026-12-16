/**
 * Mode d'emploi du plugin Claude Code `mnemo`, côté utilisateur. Source technique :
 * `packages/claude-plugin/README.md`. `tests/architecture/plugin-commands.test.ts` vérifie que
 * chaque commande de `packages/claude-plugin/commands/` a ici une entrée, au même `argumentHint`.
 */

export const PLUGIN_MARKETPLACE = 'allobrice/context-hub'
export const PLUGIN_ID = 'mnemo@mnemo'
export const PLUGIN_README_URL =
  'https://github.com/allobrice/context-hub/blob/main/packages/claude-plugin/README.md'

export type PluginCommandGroup = 'workspace' | 'missions' | 'worker'

export interface PluginCommand {
  /** Nom du fichier de `commands/`, sans extension : la commande est `/mnemo:<name>`. */
  name: string
  /** `argument-hint` de la commande, à l'identique ; absent si elle n'a pas d'argument. */
  argumentHint?: string
  group: PluginCommandGroup
  summary: string
  example: string
}

export const PLUGIN_COMMAND_GROUPS: readonly { group: PluginCommandGroup; title: string }[] = [
  { group: 'workspace', title: 'Workspace' },
  { group: 'missions', title: 'Missions' },
  { group: 'worker', title: 'Mode ouvrier' },
]

export const PLUGIN_COMMANDS: readonly PluginCommand[] = [
  {
    name: 'new',
    argumentHint: '"<titre>" [label]',
    group: 'workspace',
    summary:
      'Crée un workspace et y rattache la session. Donne la commande que les autres sessions lancent pour le rejoindre.',
    example: '/mnemo:new "Migration auth" api-1',
  },
  {
    name: 'join',
    argumentHint: '<slug> [label]',
    group: 'workspace',
    summary:
      'Rattache la session à un workspace : résumé de l’objectif, des zones réservées, des décisions et des questions, puis les nouvelles entrées à chaque prompt.',
    example: '/mnemo:join migration-auth web-1',
  },
  {
    name: 'status',
    group: 'workspace',
    summary:
      'État de la session : workspace et label, sessions actives, mes zones réservées, entrées non lues.',
    example: '/mnemo:status',
  },
  {
    name: 'leave',
    group: 'workspace',
    summary: 'Libère les zones de la session, la détache du workspace et publie une passation.',
    example: '/mnemo:leave',
  },
  {
    name: 'missions',
    group: 'missions',
    summary: 'File des missions à traiter pour le repo courant, sans en prendre aucune.',
    example: '/mnemo:missions',
  },
  {
    name: 'take',
    argumentHint: '<slug>',
    group: 'missions',
    summary:
      'Prend une mission précise. La session vérifie la fraîcheur du code, montre le prompt et attend votre accord avant d’agir.',
    example: '/mnemo:take audit-perf-home-images',
  },
  {
    name: 'next',
    argumentHint: '[tag…]',
    group: 'missions',
    summary:
      'Prend la mission prête la plus prioritaire (puis la plus ancienne), filtrée par tags. Même accord que pour take.',
    example: '/mnemo:next web',
  },
  {
    name: 'mission-create',
    argumentHint: '[ce qu’il faut transformer en missions]',
    group: 'missions',
    summary:
      'Transforme le travail de la session en missions, une par objectif vérifiable, après votre accord sur la liste.',
    example: '/mnemo:mission-create les axes de l’audit de performance',
  },
  {
    name: 'worker',
    argumentHint: '<lot> <tag> | stop',
    group: 'worker',
    summary:
      'Déroule les missions validées d’un lot pour un tag avec un seul accord, donné par cette commande tapée. stop ferme le mode.',
    example: '/mnemo:worker badge-verifie web',
  },
]

/** Syntaxe affichée : `/mnemo:<name> <argumentHint>`. */
export function commandUsage(command: PluginCommand): string {
  const base = `/mnemo:${command.name}`
  return command.argumentHint === undefined ? base : `${base} ${command.argumentHint}`
}

export const PLUGIN_VARIABLES: readonly { name: string; fallback: string; role: string }[] = [
  {
    name: 'MNEMO_TOKEN',
    fallback: 'aucun (obligatoire)',
    role: 'Jeton d’agent, envoyé par le serveur MCP et les hooks. Jamais écrit sur disque.',
  },
  {
    name: 'MNEMO_URL',
    fallback: 'http://127.0.0.1:8787',
    role: 'URL du serveur Mnémosyne, sans /mcp.',
  },
  {
    name: 'MNEMO_FAIL_MODE',
    fallback: 'open',
    role: 'Serveur injoignable lors d’une écriture : open avertit sans bloquer, closed bloque.',
  },
  {
    name: 'MNEMO_REPO',
    fallback: 'déduit du remote git',
    role: 'Repo owner/name de la session, si le remote origin ne convient pas.',
  },
]

/** URL du serveur pour `MNEMO_URL` : celle du MCP sans `/mcp` ; `null` si elle n'est pas connue. */
export function serverUrlOf(mcpUrl: string | null): string | null {
  if (mcpUrl === null) return null
  return mcpUrl.replace(/\/mcp\/?$/, '')
}
