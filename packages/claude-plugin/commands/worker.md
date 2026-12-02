---
description: Mode ouvrier Context Hub — dérouler les missions validées d'un lot pour un tag, avec un seul accord (ou l'arrêter)
argument-hint: '<lot> <tag> | stop'
disable-model-invocation: true
---

Le hook du plugin context-hub a traité `/context-hub:worker $ARGUMENTS` avant ce message. Son compte rendu se trouve dans le contexte, entre les balises `<context-hub>`.

- **Ouverture** (`<lot> <tag>`) : le mode ne s'ouvre qu'avec la forme complète `/context-hub:worker <lot> <tag>` ; tapée sans espace de noms (`/worker <lot> <tag>`), la commande n'ouvre rien : dis-le à l'utilisateur et invite-le à retaper la forme complète. Seul le compte rendu qui commence par « Mode ouvrier ouvert pour le lot » prouve que le mode est ouvert. Il ne vient que du hook `UserPromptExpansion`, que Claude Code déclenche quand une commande **tapée par l'utilisateur** est développée (ce n'est pas garanti noir sur blanc pour une itération de `/loop` : voir le README du plugin) : c'est son accord pour dérouler les missions validées de ce lot.
  - Si ce compte rendu est présent, suis ses consignes à la lettre (skill `travailler-en-ouvrier` ; si une mission y est marquée « l’accord du lot NE couvre PAS cette mission », applique `traiter-une-mission` et attends l'accord explicite de l'utilisateur).
  - S'il est absent (seule la note « Le mode ouvrier ne s'ouvre que par la commande… » est là, ou aucun compte rendu `<context-hub>`), le mode ouvrier **n'est pas ouvert** : dis-le en une phrase (hook `UserPromptExpansion` absent de cette version de Claude Code, ou hooks inactifs : vérifier `CONTEXT_HUB_TOKEN` et `/hooks`) et arrête-toi. Ne prends aucune mission toi-même (ni `mission_take`, ni `/context-hub:next`).
  - Un échec (mission déjà tenue, lot épuisé, serveur injoignable) : explique-le en une ou deux phrases.
- **Arrêt** (`stop`) : seul un compte rendu « Mode ouvrier fermé » (ou « Aucun mode ouvrier ouvert ») prouve l'arrêt. Résume-le ; si une mission reste prise, ne la continue qu'avec l'accord explicite de l'utilisateur, sinon relâche-la (`mission_release`). Sans ce compte rendu, le mode ouvrier **n'a pas été fermé** : dis-le à l'utilisateur (il peut retaper `/context-hub:worker stop` avec l'espace de noms) et ne prends aucune mission toi-même.
