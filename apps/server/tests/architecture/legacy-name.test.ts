/**
 * Ancien nom : les variables d'environnement s'appellent `MNEMO_*`, sans repli. Aucun fichier suivi
 * par git ne doit encore citer l'ancien préfixe, hors historique figé (migrations Drizzle déjà
 * générées, plans et specs datés) et `design/` (kits de design, lecture seule).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const REPO = join(import.meta.dirname, '../../../..')

/** Assemblé en morceaux : ce fichier ne doit pas se trouver lui-même. */
const LEGACY_PREFIX = ['CONTEXT', 'HUB', ''].join('_')

const EXCLUDED = [/^design\//, /^docs\/superpowers\//, /^apps\/server\/drizzle\/.*\.sql$/]

/** Fichiers suivis et nouveaux fichiers non ignorés (les `.env` locaux sont ignorés). */
function repoFiles(): string[] {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: REPO,
    encoding: 'utf8',
  })
  return output
    .split('\n')
    .filter((path) => path !== '' && !EXCLUDED.some((pattern) => pattern.test(path)))
    .filter((path) => existsSync(join(REPO, path)))
}

describe('ancien nom', () => {
  it("aucune variable d'environnement à l'ancien préfixe", () => {
    const offenders = repoFiles().filter((path) =>
      readFileSync(join(REPO, path), 'utf8').includes(LEGACY_PREFIX),
    )
    expect(offenders).toEqual([])
  })
})
