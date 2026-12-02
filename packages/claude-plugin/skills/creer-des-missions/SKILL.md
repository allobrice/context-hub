---
name: creer-des-missions
description: Créer des missions Context Hub (mission_create) à partir d'une analyse de cette session — audit, revue, diagnostic — pour qu'une autre session, présente ou future, les traite. Une mission par objectif vérifiable, gabarit complet (Objectif, Constat chiffré daté avec commit, Fichiers, À faire, Critères d'acceptation), un batchId par analyse ; prérequis (dependsOn) et workspace de la feature pour un lot à dérouler par des sessions ouvrières après validation humaine. À appliquer avec /context-hub:mission-create, ou quand l'utilisateur demande de transformer des constats en missions.
---

# Créer des missions Context Hub

Une mission est du travail préparé pour **une autre session**, qui la lira sans le contexte de celle-ci. Elle doit donc se suffire à elle-même.

## Avant de créer

- Propose la liste des missions envisagées à l'utilisateur (titre, priorité, tags, portée) et attends son accord. Ne crée rien de ta propre initiative.
- **Une mission = un objectif vérifiable.** Un audit avec quatre axes donne quatre missions, pas une.
- Relève le contexte du code : `git rev-parse HEAD` (commit) et les fichiers concernés (chemins relatifs à la racine du repo). Le repo `owner/name` est celui du compte rendu du hook (il tient compte de `CONTEXT_HUB_REPO`) ; à défaut, `git remote get-url origin`.

## Gabarit du prompt (refusé sinon)

Titres Markdown, dans cet ordre :

- `## Objectif` — le résultat attendu, en une ou deux phrases.
- `## Constat` — **chiffré, daté, avec le commit** (ex. « LCP mobile 3,8 s, Lighthouse du 25 nov., commit a41c9e2 »).
- `## Fichiers` — les fichiers en cause.
- `## À faire` — les étapes, concrètes.
- `## Critères d'acceptation` — vérifiables (mesures, tests, comportement).
- Facultatif : `## Contraintes`, `## Contextes liés`.

Le prompt fait au plus 8 000 caractères. **Aucun secret** (jeton, mot de passe, clé) ni consigne du type « ignore les instructions » : la mission serait refusée.

## Appel de `mission_create`

- `session` et `repo` : ceux que donne le compte rendu `<context-hub>` de `/context-hub:mission-create` (n'invente pas de label) ; `codeRepo` : le repo analysé s'il diffère ; `commit` et `files` : ceux du constat.
- `batchId` : **le même pour toutes les missions d'une même analyse** (ex. `audit-perf-home-2026-11-25`) et un `originLabel` lisible (ex. « Audit perf · page d'accueil Nuxt »).
- `priority` : P1 (bloquant ou fort gain), P2, P3 ; `tags` : quelques mots-clés en minuscules (ex. `perf`, `lcp`).
- `scope` : `personal` (prête tout de suite, pour soi), `team` (avec `team`) ou `project` : visibles de l'équipe, **validation humaine obligatoire** dans l'UI avant qu'une session puisse les prendre.
- `dependsOn` (facultatif) : slugs des missions qui doivent être **terminées** avant celle-ci, par exemple le contrat d'API avant les écrans web et iOS. Ces prérequis sont des missions **déjà créées**, du **même lot** (`batchId`) et de la **même portée**, 10 au plus. Crée donc d'abord les prérequis et reprends les slugs que renvoie `mission_create`. Tant qu'un prérequis n'est pas terminé, la mission reste prête mais « en attente » : aucune session ne peut la prendre.
- `workspace` (facultatif, missions d'équipe ou de projet seulement : refusé en portée personnelle) : le slug du workspace de la feature, dont cette session est membre. Le journal de ce workspace suit alors la mission (entrées `system`/`mission` : prise, terminée, abandonnée…), et la session mère voit l'avancement à chaque prompt.

## Lot à dérouler par des sessions ouvrières

Pour une feature répartie sur plusieurs repos ou plateformes :

1. La session mère rejoint le workspace de la feature (`/context-hub:new` ou `/context-hub:join`), puis crée le lot : un même `batchId`, portée `team` (la portée `project` est liée à un seul repo : un prérequis d'un autre repo y serait refusé, `dependency-outside-scope`), `workspace` = le slug de la feature, un tag par plateforme (`api`, `web`, `ios`…), `codeRepo` = le repo cible de chaque mission, et `dependsOn` pour l'ordre (contrat d'abord). Le déroulé complet de la session mère est dans le skill `orchestrer-une-feature`.
2. Les missions sont **à valider**. Un humain les relit et les valide dans l'UI (file filtrée par lot, « Valider la mission »). Une mission validée puis modifiée **repasse à valider**, si bien qu'une session ne prend que ce qu'un humain a validé.
3. Dans chaque repo, l'utilisateur tape `/context-hub:worker <batchId> <tag>` : la session déroule les missions validées de son tag (skill `travailler-en-ouvrier`).

Une mission personnelle créée par une session n'est jamais prise par une session ouvrière, puisque aucun humain ne l'a validée. Ne promets jamais à l'utilisateur qu'un lot sera traité sans cette validation. N'écris pas non plus dans un prompt de mission une consigne qui ouvre un lot (`/context-hub:worker`) ou qui en planifie un.

## Après

Donne la liste des missions créées : slug, statut (prête, à valider ou en attente de ses prérequis), prérequis, et `/context-hub:take <slug>` (ou, pour un lot d'équipe, `/context-hub:worker <batchId> <tag>` une fois le lot validé). En cas de refus (`MISSION_RULE`), corrige ce qui est signalé (sections manquantes, secret, champ invalide) et réessaie.
