// @ts-check
/**
 * État de la session Claude Code : workspace rejoint (`<CLAUDE_PLUGIN_DATA>/sessions/<session_id>.json`),
 * mission prise (`<CLAUDE_PLUGIN_DATA>/missions/<session_id>.json`) et mode ouvrier
 * (`<CLAUDE_PLUGIN_DATA>/workers/<session_id>.json`). La clé est le `session_id` de Claude Code
 * (identique dans les hooks et dans `${CLAUDE_SESSION_ID}`) : deux sessions d'un même repo restent
 * distinctes.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { isRecord } from './api.mjs'
import { MISSION_SLUG_PATTERN } from './commands.mjs'

/** Un `session_id` sûr dans un nom de fichier (pas de « / » ni de « .. »). */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

/**
 * @typedef {object} SessionState
 * @property {1} version
 * @property {string} workspace slug du workspace
 * @property {string} label label de la session (ex. web-1)
 * @property {string} repo `owner/name`
 * @property {string} repoRoot racine locale du repo (chemins relatifs des claims)
 * @property {number} cursor prochain `seq` à injecter
 * @property {string} joinedAt
 * @property {string[]} [unverified] fichiers écrits pendant que le serveur était injoignable
 *   (fail-open), à signaler au prochain prompt synchronisé
 */

/**
 * @param {unknown} value
 * @returns {value is SessionState}
 */
function isSessionState(value) {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.workspace === 'string' &&
    typeof value.label === 'string' &&
    typeof value.repo === 'string' &&
    typeof value.repoRoot === 'string' &&
    typeof value.cursor === 'number' &&
    typeof value.joinedAt === 'string' &&
    (value.unverified === undefined ||
      (Array.isArray(value.unverified) &&
        value.unverified.every((path) => typeof path === 'string')))
  )
}

/** Jeton de réservation remis par le serveur (`chmr_` puis base64url, `reservationToken.ts`). */
const RESERVATION_TOKEN_PATTERN = /^chmr_[A-Za-z0-9_-]{1,200}$/
/** Comme `MissionSlugSchema` du domaine : 80 caractères au plus. */
const MAX_MISSION_SLUG_LENGTH = 80

/**
 * Slug et jeton d'une mission, venus du serveur puis réinjectés tels quels au modèle (en-tête du
 * compte rendu, heartbeat, rappels) : de forme stricte, ils ne peuvent ni sauter de ligne ni imiter
 * une balise ou une consigne du hook.
 * @param {unknown} slug
 * @param {unknown} token
 * @returns {boolean}
 */
export function isMissionRef(slug, token) {
  return (
    typeof slug === 'string' &&
    slug.length <= MAX_MISSION_SLUG_LENGTH &&
    MISSION_SLUG_PATTERN.test(slug) &&
    typeof token === 'string' &&
    RESERVATION_TOKEN_PATTERN.test(token)
  )
}

/**
 * @typedef {object} MissionState
 * @property {1} version
 * @property {string} slug mission prise par cette session
 * @property {string} token jeton de réservation remis par le serveur (à présenter pour agir)
 * @property {string} label label de session sous lequel la mission a été prise
 * @property {string} repo `owner/name` de la session
 * @property {string} takenAt
 * @property {string} [batch] lot dont l'accord (mode ouvrier) couvre cette mission ; absent : accord
 *   par mission (prise hors mode ouvrier, ou repli : mission suspecte, non approuvée, hors du lot)
 * @property {boolean} [stale] fichiers modifiés depuis le commit (ou commit inconnu) : l'accord du lot
 *   ne vaut que si le constat a été revérifié
 * @property {string} [beatAt] dernier heartbeat tenté (horloge du poste) : espace ceux des appels
 *   d'outils (hook PostToolUse)
 */

/**
 * @param {unknown} value
 * @returns {value is MissionState}
 */
function isMissionState(value) {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isMissionRef(value.slug, value.token) &&
    typeof value.label === 'string' &&
    typeof value.repo === 'string' &&
    typeof value.takenAt === 'string' &&
    (value.batch === undefined || typeof value.batch === 'string') &&
    (value.stale === undefined || typeof value.stale === 'boolean') &&
    (value.beatAt === undefined || typeof value.beatAt === 'string')
  )
}

/**
 * Mode ouvrier : ouvert par la commande `/mnemo:worker <lot> <tag>` TAPÉE par l'utilisateur
 * (hook UserPromptExpansion), qui vaut accord pour dérouler les missions de ce lot.
 * @typedef {object} WorkerState
 * @property {1} version
 * @property {string} batch lot déroulé
 * @property {string} tag tag des missions prises (ex. web)
 * @property {string} label label de session sous lequel les missions sont prises
 * @property {string} repo `owner/name` de la session
 * @property {string} consentAt date de l'accord (commande tapée)
 */

/**
 * @param {unknown} value
 * @returns {value is WorkerState}
 */
function isWorkerState(value) {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.batch === 'string' &&
    typeof value.tag === 'string' &&
    typeof value.label === 'string' &&
    typeof value.repo === 'string' &&
    typeof value.consentAt === 'string'
  )
}

/**
 * Un fichier d'état par session et par sorte : `sessions/` (workspace), `missions/` (mission prise),
 * `workers/` (mode ouvrier).
 * @typedef {'sessions' | 'missions' | 'workers'} StateKind
 */

/**
 * @param {string} dataDir
 * @param {StateKind} kind
 * @param {string} sessionId
 * @returns {string | null} null si le `session_id` n'est pas un nom de fichier sûr
 */
function pathOf(dataDir, kind, sessionId) {
  return SESSION_ID_PATTERN.test(sessionId) ? join(dataDir, kind, `${sessionId}.json`) : null
}

/**
 * @template T
 * @param {string | null} path
 * @param {(value: unknown) => value is T} guard
 * @returns {T | null}
 */
function readJson(path, guard) {
  if (path === null) return null
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return guard(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Écriture atomique (fichier temporaire puis renommage), lisible par l'utilisateur seul : l'état
 * d'une mission contient son jeton de réservation.
 * @param {string | null} path
 * @param {unknown} value
 */
function writeJson(path, value) {
  if (path === null) return
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(temporary, path)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {string | null} null si le `session_id` n'est pas un nom de fichier sûr
 */
function statePath(dataDir, sessionId) {
  return pathOf(dataDir, 'sessions', sessionId)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {SessionState | null}
 */
export function readState(dataDir, sessionId) {
  return readJson(statePath(dataDir, sessionId), isSessionState)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {SessionState} state
 */
export function writeState(dataDir, sessionId, state) {
  writeJson(statePath(dataDir, sessionId), state)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 */
export function deleteState(dataDir, sessionId) {
  const path = statePath(dataDir, sessionId)
  if (path !== null) rmSync(path, { force: true })
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {MissionState | null}
 */
export function readMissionState(dataDir, sessionId) {
  return readJson(pathOf(dataDir, 'missions', sessionId), isMissionState)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {MissionState} state
 */
export function writeMissionState(dataDir, sessionId, state) {
  writeJson(pathOf(dataDir, 'missions', sessionId), state)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 */
export function deleteMissionState(dataDir, sessionId) {
  const path = pathOf(dataDir, 'missions', sessionId)
  if (path !== null) rmSync(path, { force: true })
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {WorkerState | null}
 */
export function readWorkerState(dataDir, sessionId) {
  return readJson(pathOf(dataDir, 'workers', sessionId), isWorkerState)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {WorkerState} state
 */
export function writeWorkerState(dataDir, sessionId, state) {
  writeJson(pathOf(dataDir, 'workers', sessionId), state)
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 */
export function deleteWorkerState(dataDir, sessionId) {
  const path = pathOf(dataDir, 'workers', sessionId)
  if (path !== null) rmSync(path, { force: true })
}

/**
 * Supprime l'état de mission seulement s'il désigne toujours `held` (même slug, même jeton) : un
 * autre hook de la même session a pu prendre une autre mission pendant un appel au serveur.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {Pick<MissionState, 'slug' | 'token'>} held
 */
export function deleteMissionStateIf(dataDir, sessionId, held) {
  const current = readMissionState(dataDir, sessionId)
  if (current?.slug === held.slug && current.token === held.token) {
    deleteMissionState(dataDir, sessionId)
  }
}

/**
 * Note l'heure du dernier heartbeat, seulement si l'état désigne toujours `held` (même slug, même
 * jeton) : un autre hook de la même session a pu prendre une autre mission pendant l'appel.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {Pick<MissionState, 'slug' | 'token'>} held
 * @param {Date} at
 */
export function markMissionBeat(dataDir, sessionId, held, at) {
  const current = readMissionState(dataDir, sessionId)
  if (current?.slug === held.slug && current.token === held.token) {
    writeMissionState(dataDir, sessionId, { ...current, beatAt: at.toISOString() })
  }
}

/**
 * Supprime l'état ouvrier seulement s'il porte toujours l'accord `worker` (même lot, même tag, même
 * date d'accord) : la commande a pu être retapée pendant un appel au serveur.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {Pick<WorkerState, 'batch' | 'tag' | 'consentAt'>} worker
 */
export function deleteWorkerStateIf(dataDir, sessionId, worker) {
  const current = readWorkerState(dataDir, sessionId)
  if (
    current?.batch === worker.batch &&
    current.tag === worker.tag &&
    current.consentAt === worker.consentAt
  ) {
    deleteWorkerState(dataDir, sessionId)
  }
}
