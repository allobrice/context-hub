import {
  NotificationDeliveryError,
  type QuestionNotifier,
} from '../application/ports/QuestionNotifier.ts'

/** URL de webhook Workflows de test (jamais appelée : le notifier factice ne fait aucun réseau). */
export const TEST_WEBHOOK =
  'https://prod-42.westeurope.logic.azure.com:443/workflows/0123abcd/triggers/manual/paths/invoke?api-version=2016-06-01&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=TeStSiGnAtUrE-secret_value'

export interface SentNotification {
  readonly url: string
  readonly payload: object
}

/** Notifier factice : garde chaque envoi ; `fail` le fait échouer comme un webhook en panne. */
export class RecordingNotifier implements QuestionNotifier {
  readonly sent: SentNotification[] = []
  fail = false

  notify(webhookUrl: string, payload: object): Promise<void> {
    if (this.fail) return Promise.reject(new NotificationDeliveryError('rejected', 500))
    this.sent.push({ url: webhookUrl, payload })
    return Promise.resolve()
  }
}
