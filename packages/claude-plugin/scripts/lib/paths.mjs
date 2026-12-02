// @ts-check
/**
 * Chemins comparés par le hook PreToolUse : résolus sur le disque (liens symboliques, `/tmp` →
 * `/private/tmp` sous macOS, repo ouvert par un lien), puis comparés segment par segment.
 */
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

/**
 * Chemin absolu résolu : le plus long ancêtre existant passe par `realpath`, la suite (fichier pas
 * encore créé) lui est rattachée telle quelle.
 * @param {string} path chemin absolu
 * @returns {string}
 */
export function realPath(path) {
  /** @type {string[]} */
  const missing = []
  let current = path
  for (;;) {
    try {
      return join(realpathSync(current), ...missing)
    } catch {
      const parent = dirname(current)
      if (parent === current) return path
      missing.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * Chemin de `path` relatif à `root`, ou null s'il est hors de `root` (ou égal à `root`). Un nom qui
 * commence par deux points (`..cache/`) reste dans `root`.
 * @param {string} root chemin absolu résolu
 * @param {string} path chemin absolu résolu
 * @returns {string | null}
 */
export function pathInside(root, path) {
  const inner = relative(root, path)
  if (inner === '' || inner === '..' || inner.startsWith(`..${sep}`) || isAbsolute(inner)) {
    return null
  }
  return inner
}
