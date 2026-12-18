/**
 * Envoi vers un webhook Workflows Teams (Power Automate) : POST JSON, timeout court, une relance sur
 * 429 / 5xx en respectant `Retry-After` (plafonné), redirections refusées.
 *
 * ⚠️ L'URL est un SECRET : elle n'apparaît dans aucune erreur levée ici (`NotificationDeliveryError`
 * ne porte que la raison et le statut). Elle est revérifiée avant l'envoi (SSRF), en plus de la revue
 * faite par le service : allowlist du domaine, puis analyse par `URL`.
 */
import {
  NOTIFY_WEBHOOK_HOST_SUFFIXES,
  reviewNotifyWebhook,
} from '@mnemo/domain/workspaces/teamsNotification.ts'

import {
  NotificationDeliveryError,
  type QuestionNotifier,
} from '../../application/ports/QuestionNotifier.ts'

export interface TeamsWorkflowNotifierOptions {
  /** Délai maximal d'une tentative, en ms (défaut : 5 s). */
  readonly timeoutMs?: number
  /** Attente maximale avant la relance, en ms (défaut : 5 s), quel que soit `Retry-After`. */
  readonly maxRetryDelayMs?: number
  /** Attente avant la relance quand `Retry-After` est absent ou illisible (défaut : 1 s). */
  readonly defaultRetryDelayMs?: number
  /** Tests : `fetch` qui redirige vers un serveur local. */
  readonly fetch?: typeof fetch
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_MAX_RETRY_DELAY_MS = 5_000
const DEFAULT_RETRY_DELAY_MS = 1_000

interface Attempt {
  readonly status: number
  readonly retryAfter: string | null
}

function isRetryable(status: number): boolean {
  return status === 429 || status >= 500
}

/** Deuxième vérification, par l'analyseur d'URL de Node : même allowlist, ni identifiants ni port. */
function checkedTarget(webhookUrl: string): string {
  const review = reviewNotifyWebhook(webhookUrl)
  if (!review.ok) throw new NotificationDeliveryError('invalid-url')
  let parsed: URL
  try {
    parsed = new URL(review.url)
  } catch {
    throw new NotificationDeliveryError('invalid-url')
  }
  const hostAllowed = NOTIFY_WEBHOOK_HOST_SUFFIXES.some((suffix) =>
    parsed.hostname.endsWith(suffix),
  )
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.port !== '' ||
    !hostAllowed
  ) {
    throw new NotificationDeliveryError('invalid-url')
  }
  return parsed.href
}

export class TeamsWorkflowNotifier implements QuestionNotifier {
  private readonly timeoutMs: number
  private readonly maxRetryDelayMs: number
  private readonly defaultRetryDelayMs: number
  private readonly fetch: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number

  constructor(options: TeamsWorkflowNotifierOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS
    this.defaultRetryDelayMs = options.defaultRetryDelayMs ?? DEFAULT_RETRY_DELAY_MS
    this.fetch = options.fetch ?? globalThis.fetch
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms)
        }))
    this.now = options.now ?? Date.now
  }

  async notify(webhookUrl: string, payload: object): Promise<void> {
    const target = checkedTarget(webhookUrl)
    const body = JSON.stringify(payload)
    let attempt = await this.post(target, body)
    if (isRetryable(attempt.status)) {
      await this.sleep(this.retryDelay(attempt.retryAfter))
      attempt = await this.post(target, body)
    }
    if (attempt.status < 200 || attempt.status >= 300) {
      throw new NotificationDeliveryError('rejected', attempt.status)
    }
  }

  /** `Retry-After` en secondes ou en date HTTP, borné à `[0, maxRetryDelayMs]`. */
  retryDelay(retryAfter: string | null): number {
    if (retryAfter === null) return this.defaultRetryDelayMs
    const trimmed = retryAfter.trim()
    const delay = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - this.now()
    if (Number.isNaN(delay)) return this.defaultRetryDelayMs
    return Math.min(Math.max(0, delay), this.maxRetryDelayMs)
  }

  private async post(target: string, body: string): Promise<Attempt> {
    let response: Response
    try {
      response = await this.fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new NotificationDeliveryError(timedOut ? 'timeout' : 'network')
    }
    // Le corps de la réponse n'est jamais lu (ni journalisé) : on le libère.
    await response.body?.cancel().catch(() => undefined)
    return { status: response.status, retryAfter: response.headers.get('retry-after') }
  }
}
