# Notification Teams d'une question publiée : plan d'implémentation

**Goal :** une question publiée dans un workspace qui a un webhook Workflows Teams envoie une Adaptive
Card dans le canal.

**Spec :** `docs/superpowers/specs/2026-12-18-notifications-teams-design.md`.

## Contraintes

- Règles de `CLAUDE.md` (racine), `apps/server/CLAUDE.md`, `apps/web/CLAUDE.md`.
- Branche `feat/notifications-teams`, un commit par tâche, message en français terminé par
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Une seule PR, pas de push sans accord.
- Fin de chaque tâche : `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert.
- Aucun appel réseau réel dans les tests.

## Tâches

- [x] **1. Domaine** : `workspaces/teamsNotification.ts` (`reviewNotifyWebhook`,
      `questionNotification`, `adaptiveCardMessage`), source système `notification`, schémas
      (`CreateWorkspaceInput.notifyWebhook`, `UpdateWorkspaceInput`, `WorkspaceDetail.notifyWebhookConfigured`)
      et tests à côté.
- [x] **2. Données** : colonne `notify_webhook_encrypted` (migration `0009` générée), store :
      `notifyWebhookConfigured` dans `WorkspaceRecord`, `create` avec le chiffré, `notifyWebhookOf`,
      `setNotifyWebhook`.
- [x] **3. Application** : port `QuestionNotifier`, `WorkspaceService` (`postEntry` notifie,
      `updateSettings`, `sendTestNotification`, `create` avec webhook), tests du service.
- [x] **4. Infrastructure** : `TeamsWorkflowNotifier` + `NoopQuestionNotifier`, câblage
      (`composition.ts`, `main.ts`, `testApp.ts`), tests sur serveur HTTP local.
- [x] **5. API** : routes PATCH et `notify-test`, erreurs, `openapi.json`, tests (canal, fuite).
- [x] **6. Front** : types OpenAPI régénérés, services HTTP et in-memory, contrat, dialogue de
      création, section « Notifications » de l'aside, tests.
- [x] **7. Docs** : `ROADMAP.md`, `apps/server/CLAUDE.md`, `apps/web/CLAUDE.md`, `.env.example` si
      besoin ; PR (étapes de création du webhook, lien `MNEMO_WEB_ORIGIN`).
