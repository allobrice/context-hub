#!/usr/bin/env node
// @ts-check
/**
 * Point d'entrée des hooks du plugin mnemo : `node hook.mjs <SessionStart|UserPromptSubmit|UserPromptExpansion|PreToolUse|PostToolUse|Stop>`.
 * Lit l'entrée JSON sur stdin, écrit au plus un objet JSON sur stdout, et sort TOUJOURS en code 0 :
 * une panne du plugin ne doit jamais bloquer la session (sauf refus explicite en PreToolUse).
 */
import { readFileSync } from 'node:fs'

import { createApi } from './lib/api.mjs'
import { readConfig } from './lib/config.mjs'
import { systemGit } from './lib/git.mjs'
import {
  isHookInput,
  onPostToolUse,
  onPreToolUse,
  onSessionStart,
  onStop,
  onUserPromptExpansion,
  onUserPromptSubmit,
} from './lib/handlers.mjs'

const HANDLERS = {
  SessionStart: onSessionStart,
  UserPromptSubmit: onUserPromptSubmit,
  UserPromptExpansion: onUserPromptExpansion,
  PreToolUse: onPreToolUse,
  PostToolUse: onPostToolUse,
  Stop: onStop,
}

/**
 * @param {string} event
 * @returns {event is keyof typeof HANDLERS}
 */
function isHandledEvent(event) {
  return Object.hasOwn(HANDLERS, event)
}

async function main() {
  const event = process.argv[2] ?? ''
  if (!isHandledEvent(event)) return
  /** @type {unknown} */
  let input
  try {
    input = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    return
  }
  if (!isHookInput(input)) return
  /** @type {import('./lib/config.mjs').Config | null} */
  let config = null
  try {
    config = readConfig(process.env)
    const deps = { config, api: createApi(config, fetch), git: systemGit, now: () => new Date() }
    const output = await HANDLERS[event](input, deps)
    if (output !== null) process.stdout.write(JSON.stringify(output))
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'inconnue'
    // Configuration illisible : le mode de panne est relu tel quel dans l'environnement.
    const failMode =
      config?.failMode ?? (process.env.MNEMO_FAIL_MODE?.trim() === 'closed' ? 'closed' : 'open')
    if (event === 'Stop' || event === 'PostToolUse') {
      // Fin de tour, appel d'outil : une panne du plugin passe sans message (pas d'avertissement à
      // chaque outil) ; le prompt suivant signale une réservation non prolongée.
      return
    }
    if (event === 'PreToolUse' && failMode === 'closed') {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `Écriture bloquée : erreur du hook mnemo (${reason}) et MNEMO_FAIL_MODE=closed.`,
          },
        }),
      )
    } else {
      process.stdout.write(JSON.stringify({ systemMessage: `mnemo : erreur du hook (${reason}).` }))
    }
  }
}

try {
  await main()
} catch {
  // Dernier filet (sortie standard fermée…) : le hook sort toujours en code 0, sans sortie.
}
