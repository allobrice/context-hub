/**
 * La page Claude Code (`src/ui/features/mcp/pluginCommands.ts`) reprend les commandes du plugin
 * (`packages/claude-plugin/commands/*.md`). Lecture des fichiers, pas d'import entre paquets.
 * En cas d'échec : ajouter, retirer ou corriger l'entrée de `PLUGIN_COMMANDS`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { PLUGIN_COMMANDS } from '../../src/ui/features/mcp/pluginCommands.ts'

const COMMANDS_DIR = join(import.meta.dirname, '../../../../packages/claude-plugin/commands')

/** `argument-hint` du front matter, sans guillemets YAML ; `undefined` s'il est absent. */
function argumentHintOf(markdown: string): string | undefined {
  const frontMatter = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? ''
  const line = frontMatter.split('\n').find((entry) => entry.startsWith('argument-hint:'))
  if (line === undefined) return undefined
  const value = line.slice('argument-hint:'.length).trim()
  const quoted = /^(['"])(.*)\1$/.exec(value)
  return quoted?.[2] ?? value
}

const pluginCommands = readdirSync(COMMANDS_DIR)
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({
    name: file.slice(0, -'.md'.length),
    argumentHint: argumentHintOf(readFileSync(join(COMMANDS_DIR, file), 'utf8')),
  }))
  .sort((a, b) => a.name.localeCompare(b.name))

describe('commandes du plugin sur la page Claude Code', () => {
  it('liste exactement les commandes du plugin', () => {
    expect(PLUGIN_COMMANDS.map(({ name }) => name).sort()).toEqual(
      pluginCommands.map(({ name }) => name),
    )
  })

  it.each(pluginCommands)('/mnemo:$name a la syntaxe du plugin', ({ name, argumentHint }) => {
    expect(PLUGIN_COMMANDS.find((command) => command.name === name)?.argumentHint).toBe(
      argumentHint,
    )
  })
})
