/** États reproduisibles des maquettes via `?mock=` (PROMPT.md). */
export const MOCK_MODES = [
  'empty',
  'loading',
  'error',
  'slow',
  'conflict',
  // Workspaces (maquettes 24, 28, 30) : liste vide, workspace fermé, accès refusé.
  'ws-empty',
  'ws-closed',
  'ws-forbidden',
  // Missions (maquette 32) : file vide.
  'missions-empty',
  // Accueil « À traiter » (maquette 01) : rien à traiter ; section Questions en erreur.
  'inbox-empty',
  'inbox-error-questions',
  // Connexion : aucune session ouverte (écran de connexion).
  'signed-out',
] as const
export type MockMode = (typeof MOCK_MODES)[number] | 'normal'

export const MOCK_PARAM = 'mock'

export function parseMockMode(search: string): MockMode {
  const value = new URLSearchParams(search).get(MOCK_PARAM)
  return MOCK_MODES.find((mode) => mode === value) ?? 'normal'
}
