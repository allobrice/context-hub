import type { QuestionNotifier } from '../../application/ports/QuestionNotifier.ts'

/** N'envoie rien : CLI, et serveur de tests sans notifier factice. */
export class NoopQuestionNotifier implements QuestionNotifier {
  notify(): Promise<void> {
    return Promise.resolve()
  }
}
