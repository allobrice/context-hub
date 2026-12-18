# Notification Teams d'une question publiée : conception

Date : 2026-12-18 · Base : `31196d0` (main)

## Intention

Une question posée dans un workspace (par une session MCP, par l'UI, ou par une session ouvrière d'un
lot de missions rattaché) n'est vue que si quelqu'un ouvre Mnémosyne. On veut la pousser dans un canal
Teams choisi par les membres du workspace.

## Objectifs

- Un workspace porte un réglage facultatif : l'URL d'un webhook **Workflows** Teams (Power Automate,
  « Post to a channel when a webhook request is received »). Saisi à la création ou plus tard.
- Chaque entrée `question` publiée dans ce workspace envoie une Adaptive Card dans ce canal.
- Une notification en échec ne fait jamais échouer la question : elle est journalisée (sans l'URL) et
  signalée dans le journal du workspace par une entrée `system/notification`.

## Non-objectifs

- Canal créé à la volée, fil par workspace, bot, app Entra (voir `ROADMAP.md`).
- Autres événements (mission à valider, handoff) et autres cibles (Slack).
- File d'envoi persistante (outbox) : un envoi perdu au redémarrage est perdu.

## Contraintes Teams

- Les connecteurs Office 365 sont retirés ; seuls les webhooks Workflows restent : POST JSON vers une
  URL signée `https://*.logic.azure.com/…` ou `https://*.powerplatform.com/…`.
- Corps : `{ "type": "message", "attachments": [{ "contentType":
"application/vnd.microsoft.card.adaptive", "content": <AdaptiveCard> }] }`.
- **Version de la card : 1.4.** Microsoft ne publie pas le maximum accepté par le bot Flow ; des
  retours de 2026 (Microsoft Q&A) signalent des échecs en 1.5. La card n'utilise que `TextBlock`,
  `RichTextBlock` / `TextRun` (1.2) et `Action.OpenUrl` (1.0), donc rien n'est perdu.
- Le message s'affiche sous l'identité « <créateur du flow> via Workflows » : ni icône ni nom propres.

## Conception

### Domaine (`packages/domain/src/workspaces/teamsNotification.ts`)

- `reviewNotifyWebhook(url)` → `{ ok: true, url } | { ok: false, reason }` : `https:`, hôte égal à
  `logic.azure.com` / `powerplatform.com` ou finissant par `.logic.azure.com` / `.powerplatform.com`,
  sans identifiants (aucun `@`), port absent ou 443, sans fragment, longueur bornée. Rejouée à l'envoi.
  Le domaine n'a pas `URL` (ni DOM ni Node) : analyse stricte par expression régulière ; l'adaptateur
  revérifie avec `URL` avant l'envoi.
- `questionNotification(workspace, entry, webOrigin)` → message neutre : titre, workspace, `#seq`,
  auteur (label de session), extrait (≤ 300 caractères, `maskSecretsIn`, espaces repliés), lien
  `webOrigin/workspaces/{slug}#question-{seq}`.
- `adaptiveCardMessage(message)` → corps JSON du webhook. Seul le titre fixe (« Question #12 ») est
  un `TextBlock` ; toute donnée attribuée (titre du workspace, auteur, extrait) est un `TextRun` dans
  un `RichTextBlock` : Teams ne l'interprète jamais en Markdown (un `TextBlock` le ferait, et
  l'échappement par `\` n'y est pas garanti). Une seule action `Action.OpenUrl` vers le lien
  ci-dessus ; aucune `Action.Submit`.
- `testNotification(workspace, webOrigin)` : message du bouton « Envoyer un test ».
- Nouvelle source système `notification`.

### Application

- Port `QuestionNotifier.notify(target: string, payload: unknown): Promise<void>`.
- `WorkspaceService.postEntry` : après `append`, si `kind === 'question'` et que le workspace a un
  webhook, déchiffrement, puis envoi. Toute erreur est attrapée : log `warn`
  (`workspace.notification_failed`, slug, seq, raison courte), puis entrée `system/notification`
  « Notification Teams non envoyée pour la question #N. ». Envoi en tâche de fond : la publication
  (MCP ou UI) ne l'attend pas, Teams pouvant répondre en plusieurs secondes ; les envois en cours
  sont suivis par le service (`settleNotifications`, pour les tests). Un envoi en cours à l'arrêt du
  serveur est perdu (pas d'outbox).
- `updateSettings(viewer, slug, { notifyWebhook })` (membre, workspace ouvert) et
  `sendTestNotification(viewer, slug)` (`{ delivered }`). Un réglage changé est journalisé
  (`system/lifecycle`, sans l'URL). Sans `Cipher` configuré, écrire un webhook est refusé
  (`WorkspaceRuleError('notify-webhook-unavailable')`).

### Données

Colonne `workspaces.notify_webhook_encrypted text` nullable (migration générée `0009`), chiffrée par
`Cipher` (`AesGcmCipher`, `MNEMO_ENCRYPTION_KEY`). `WorkspaceRecord.notifyWebhookConfigured` pour la
lecture ; le chiffré n'est lu que par `notifyWebhookOf(workspaceId)`.

### Infrastructure

`TeamsWorkflowNotifier` (`infrastructure/notifications/`) : `fetch` POST JSON, timeout 5 s,
`redirect: 'error'`, une seule relance sur 429 / 5xx après `Retry-After` (plafonné à 5 s, 1 s par
défaut), URL revalidée par le domaine avant tout envoi. Erreurs sans l'URL. `NoopQuestionNotifier`
pour les tests et un serveur sans configuration.

### API

- `CreateWorkspaceInput.notifyWebhook?: string | null`.
- `PATCH /api/workspaces/{slug}` (`UpdateWorkspaceInput { notifyWebhook: string | null }`).
- `POST /api/workspaces/{slug}/notify-test` → 200 `{ delivered: boolean }` (un échec d'envoi n'est pas
  une erreur d'API : pas de nouveau code), ou 422 `WORKSPACE_RULE` (`notify-webhook-missing`).
- Lecture : `WorkspaceDetail.notifyWebhookConfigured: boolean`, jamais l'URL.
- Les deux routes sont humaines (hors `AGENT_MUTATIONS`). Rien côté MCP.

### UI

`CreateWorkspaceDialog` : champ `password` facultatif « Webhook Teams » avec l'aide « URL d'un webhook
Workflows Teams. Elle est traitée comme un secret. ». `WorkspaceAside` : section « Notifications » :
« Teams : configuré » + « Envoyer un test » + « Retirer », ou le champ et « Enregistrer ».

## Sécurité

- Secret : chiffré au repos, jamais dans les réponses, logs, erreurs, entrées `system`, MCP. Test : la
  valeur n'apparaît dans aucune réponse des routes workspace ni dans les logs capturés.
- SSRF : allowlist à l'écriture et à l'envoi ; `redirect: 'error'`.
- Contenu non fiable : extrait borné, secrets masqués, Markdown neutralisé, aucun lien construit à
  partir du contenu.

## Tests

Domaine (validation, message, card), service (notifie une fois, pas pour note/décision, pas sans
webhook, échec → question publiée + entrée `system`), adaptateur (serveur HTTP local : succès, 429 puis
succès, 500 deux fois, redirection refusée, timeout), routes (création, PATCH, test, canal agent 403,
aucune fuite), contrat web in-memory et HTTP.
