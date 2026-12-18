/**
 * Envoi d'une notification de question vers un canal externe (webhook Workflows Teams).
 *
 * ⚠️ L'URL du webhook est un SECRET : une implémentation ne la met jamais dans un message d'erreur,
 * un log ni une valeur renvoyée.
 */
export interface QuestionNotifier {
  /**
   * POST du corps JSON `payload` vers `webhookUrl` (déjà revue par `reviewNotifyWebhook`).
   * @throws NotificationDeliveryError
   */
  notify(webhookUrl: string, payload: object): Promise<void>
}

export type NotificationFailure = 'invalid-url' | 'timeout' | 'network' | 'rejected'

/** Échec d'envoi, sans l'URL : seuls la raison et le statut HTTP éventuel sont conservés. */
export class NotificationDeliveryError extends Error {
  constructor(
    readonly reason: NotificationFailure,
    readonly status: number | null = null,
  ) {
    super(`Notification non envoyée : ${reason}${status === null ? '' : ` (HTTP ${status})`}`)
    this.name = 'NotificationDeliveryError'
  }
}
