/**
 * `globalSetup` Vitest : migre UNE base PGlite pour toute la suite et dépose son répertoire de données
 * dans un fichier temporaire ; chaque test en charge une copie (`createPgliteDatabase`).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { TestProject } from 'vitest/node'

import { migratedDataDir } from './pgliteDatabase.ts'

declare module 'vitest' {
  export interface ProvidedContext {
    pgliteDataDir: string
  }
}

let directory: string | undefined

export async function setup(project: TestProject): Promise<void> {
  directory = await mkdtemp(join(tmpdir(), 'context-hub-pglite-'))
  const file = join(directory, 'migrated.tar')
  const dataDir = await migratedDataDir()
  await writeFile(file, Buffer.from(await dataDir.arrayBuffer()))
  project.provide('pgliteDataDir', file)
}

export async function teardown(): Promise<void> {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
}
