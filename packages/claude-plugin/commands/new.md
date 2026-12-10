---
description: Créer un workspace Context Hub et le rejoindre
argument-hint: '"<titre>" [label]'
disable-model-invocation: true
---

Le hook du plugin mnemo a traité `/mnemo:new $ARGUMENTS` avant ce message. Son compte rendu se trouve dans le contexte, entre les balises `<mnemo>`.

- En cas d'échec (slug déjà pris, serveur injoignable…), explique-le et propose une correction (autre titre, `/mnemo:join <slug>` si le workspace existe déjà).
- Sinon, confirme en 3 lignes : le slug créé, ton label de session, et la commande que les autres sessions doivent lancer (`/mnemo:join <slug>`). Rappelle que l'objectif et les repos se complètent dans l'UI Context Hub, et que les autres utilisateurs doivent y être invités.
- Si aucun compte rendu `<mnemo>` n'est présent, les hooks du plugin ne sont pas actifs : dis-le (vérifier `MNEMO_TOKEN` et `/hooks`).
