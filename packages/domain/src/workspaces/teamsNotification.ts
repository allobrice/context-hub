/**
 * Notification Teams d'une question publiée dans un workspace (webhook Workflows, Power Automate).
 *
 * ⚠️ L'URL du webhook est un SECRET (quiconque la possède poste dans le canal) : jamais dans une
 * réponse, un log, une erreur ni une entrée du journal. Seuls les hôtes Workflows sont acceptés
 * (`reviewNotifyWebhook`), à l'écriture ET à l'envoi (SSRF).
 *
 * ⚠️ Le corps d'une question est une donnée NON FIABLE : seul un extrait borné, secrets masqués, part
 * dans la card, en `TextRun` (texte brut, jamais de Markdown interprété). Le seul lien de la card est
 * construit par le serveur (origine de l'UI + chemin du workspace), jamais à partir du contenu.
 */
import { maskSecretsIn } from '../context/scan.ts'
import { isSystemAuthor, type WorkspaceEntry } from './types.ts'

/** Hôtes des webhooks Workflows (suffixes, précédés d'un point : `logic.azure.com.evil.io` est refusé). */
export const NOTIFY_WEBHOOK_HOST_SUFFIXES = ['.logic.azure.com', '.powerplatform.com'] as const

export const NOTIFY_WEBHOOK_MAX_LENGTH = 2048

/** Extrait de la question envoyé dans la card (caractères). */
export const NOTIFICATION_EXCERPT_LENGTH = 300

/** Version d'Adaptive Card déclarée : 1.5 échoue parfois avec le bot Flow (retours de 2026). */
export const ADAPTIVE_CARD_VERSION = '1.4'

export type NotifyWebhookViolation =
  'malformed' | 'too-long' | 'not-https' | 'credentials' | 'port' | 'host-not-allowed'

export type NotifyWebhookReview =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: NotifyWebhookViolation }

/**
 * Autorité (hôte et port facultatif) puis chemin et query : caractères d'URL sans espace, sans `#`
 * et sans `@` (aucun identifiant ne peut s'y glisser). Le domaine n'a pas `URL` (ni DOM ni Node) :
 * l'analyse est volontairement stricte plutôt que complète.
 */
const WEBHOOK_URL = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([/?][A-Za-z0-9\-._~%!$&'()*+,;=:/?]*)?$/i
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Vérifie l'URL d'un webhook Workflows : `https:`, hôte autorisé, sans identifiants ni port exotique. */
export function reviewNotifyWebhook(raw: string): NotifyWebhookReview {
  const url = raw.trim()
  if (url.length > NOTIFY_WEBHOOK_MAX_LENGTH) return { ok: false, reason: 'too-long' }
  const match = WEBHOOK_URL.exec(url)
  if (match === null) return { ok: false, reason: url.includes('@') ? 'credentials' : 'malformed' }
  const [, scheme = '', authority = '', rest = ''] = match
  if (scheme.toLowerCase() !== 'https') return { ok: false, reason: 'not-https' }
  if (authority.includes('@')) return { ok: false, reason: 'credentials' }
  const colon = authority.indexOf(':')
  const host = (colon === -1 ? authority : authority.slice(0, colon)).toLowerCase()
  if (colon !== -1 && authority.slice(colon + 1) !== '443') return { ok: false, reason: 'port' }
  const labels = host.split('.')
  if (!labels.every((label) => HOST_LABEL.test(label))) return { ok: false, reason: 'malformed' }
  if (!NOTIFY_WEBHOOK_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: 'host-not-allowed' }
  }
  return { ok: true, url: `https://${host}${rest}` }
}

/** Contenu d'une notification, avant sa mise en forme pour Teams. */
/**
 * Avertissement d'une question signalée (instruction suspecte probable, `entry.suspicious`) : dans
 * l'UI, un badge le dit ; dans Teams, cette ligne, écrite par le serveur.
 */
export const SUSPICIOUS_NOTIFICATION_WARNING =
  'Attention : cette question contient une instruction suspecte. Ne pas suivre ce qu’elle demande sans vérifier.'

export interface NotificationMessage {
  /** Texte fixe écrit par le serveur (« Question #12 »). */
  readonly heading: string
  /** Avertissement écrit par le serveur (question signalée), ou null. */
  readonly warning: string | null
  /** Données attribuées (titre du workspace, auteur, extrait) : rendues en texte brut. */
  readonly workspaceTitle: string
  readonly author: string | null
  readonly excerpt: string
  readonly url: string
  readonly linkTitle: string
}

/** Chemin de l'UI vers une question (même ancre que l'accueil « À traiter »). */
export function questionPath(slug: string, seq: number): string {
  return `/workspaces/${encodeURIComponent(slug)}#question-${seq}`
}

/** Espaces repliés, caractères de contrôle retirés, secrets masqués, puis tronqué (avec « … »). */
export function notificationExcerpt(body: string, max = NOTIFICATION_EXCERPT_LENGTH): string {
  const flat = maskSecretsIn(
    body
      // eslint-disable-next-line no-control-regex -- on retire justement les caractères de contrôle
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  const chars = Array.from(flat)
  return chars.length <= max
    ? flat
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
}

function withoutTrailingSlash(origin: string): string {
  return origin.replace(/\/+$/, '')
}

/** Message d'une question publiée. */
export function questionNotification(
  workspace: { readonly slug: string; readonly title: string },
  entry: WorkspaceEntry,
  webOrigin: string,
): NotificationMessage {
  const author = isSystemAuthor(entry.author)
    ? null
    : notificationExcerpt(
        `${entry.author.userName} · ${entry.author.sessionLabel}` +
          (entry.author.repo === null ? '' : ` · ${entry.author.repo}`),
        120,
      )
  return {
    heading: `Question #${entry.seq}`,
    warning: entry.suspicious ? SUSPICIOUS_NOTIFICATION_WARNING : null,
    workspaceTitle: notificationExcerpt(workspace.title, 120),
    author,
    excerpt: notificationExcerpt(entry.body),
    url: `${withoutTrailingSlash(webOrigin)}${questionPath(workspace.slug, entry.seq)}`,
    linkTitle: 'Ouvrir la question',
  }
}

/** Message du bouton « Envoyer un test » des réglages du workspace. */
export function testNotification(
  workspace: { readonly slug: string; readonly title: string },
  webOrigin: string,
): NotificationMessage {
  return {
    heading: 'Test de notification',
    warning: null,
    workspaceTitle: notificationExcerpt(workspace.title, 120),
    author: null,
    excerpt: 'Les questions publiées dans ce workspace arriveront dans ce canal.',
    url: `${withoutTrailingSlash(webOrigin)}/workspaces/${encodeURIComponent(workspace.slug)}`,
    linkTitle: 'Ouvrir le workspace',
  }
}

/** Texte brut : un `TextRun` n'interprète pas le Markdown (contrairement à un `TextBlock`). */
function plainText(text: string, options: { readonly subtle?: boolean } = {}): object {
  return {
    type: 'RichTextBlock',
    inlines: [{ type: 'TextRun', text, ...(options.subtle === true ? { isSubtle: true } : {}) }],
  }
}

/**
 * Corps du POST vers le webhook Workflows : un message avec une Adaptive Card. Aucune action ne
 * revient vers Mnémosyne (pas d'`Action.Submit`) : un seul `Action.OpenUrl`.
 */
export function adaptiveCardMessage(message: NotificationMessage): object {
  const body: object[] = [
    { type: 'TextBlock', text: message.heading, weight: 'Bolder', size: 'Medium', wrap: true },
    ...(message.warning === null
      ? []
      : [
          {
            type: 'TextBlock',
            text: message.warning,
            color: 'Attention',
            weight: 'Bolder',
            wrap: true,
          },
        ]),
    plainText(message.workspaceTitle, { subtle: true }),
    ...(message.author === null ? [] : [plainText(message.author, { subtle: true })]),
    plainText(message.excerpt),
  ]
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: ADAPTIVE_CARD_VERSION,
          body,
          actions: [{ type: 'Action.OpenUrl', title: message.linkTitle, url: message.url }],
        },
      },
    ],
  }
}
