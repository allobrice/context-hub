#!/usr/bin/env node
// @ts-check
/**
 * Point d'entrée des hooks du plugin context-hub : `node hook.mjs <SessionStart|UserPromptSubmit|UserPromptExpansion|PreToolUse|Stop>`.
 * Lit l'entrée JSON sur stdin, écrit au plus un objet JSON sur stdout, et sort TOUJOURS en code 0 :
 * une panne du plugin ne doit jamais bloquer la session (sauf refus explicite en PreToolUse).
 */
import { readFileSync } from 'node:fs'

import { createApi } from './lib/api.mjs'
import { readConfig } from './lib/config.mjs'
import { systemGit } from './lib/git.mjs'
import {
  isHookInput,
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
      config?.failMode ??
      (process.env.CONTEXT_HUB_FAIL_MODE?.trim() === 'closed' ? 'closed' : 'open')
    if (event === 'Stop') {
      // Fin de tour : une panne du plugin laisse la session s'arrêter, sans message.
      return
    }
    if (event === 'PreToolUse' && failMode === 'closed') {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `Écriture bloquée : erreur du hook context-hub (${reason}) et CONTEXT_HUB_FAIL_MODE=closed.`,
          },
        }),
      )
    } else {
      process.stdout.write(
        JSON.stringify({ systemMessage: `context-hub : erreur du hook (${reason}).` }),
      )
    }
  }
}

try {
  await main()
} catch {
  // Dernier filet (sortie standard fermée…) : le hook sort toujours en code 0, sans sortie.
}
