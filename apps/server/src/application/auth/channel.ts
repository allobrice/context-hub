/**
 * Canal par lequel une requête est authentifiée. `agent` : jeton Bearer d'une session Claude Code
 * (MCP et REST du plugin). `ui` : session cookie de l'UI, seule autorisée aux actions humaines
 * (validation des missions, création « humaine », écriture des contextes).
 */
export type AuthChannel = 'agent' | 'ui'
