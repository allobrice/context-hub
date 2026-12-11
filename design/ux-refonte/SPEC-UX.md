# SPEC-UX : accueil « À traiter », Missions, Workspace

Prime sur `design/ui-v1/SPEC.md` pour ces trois écrans. Tout le reste de `design/ui-v1/SPEC.md` reste valable (tokens, composants, accessibilité WCAG 2.2 AA, contenu de contexte = donnée non fiable).

## 0. Constat (usage réel au 10/12/2026)

- 46 missions, dont **10 « À valider »** qui expirent sous 3 jours. Valider une mission demande aujourd'hui d'ouvrir son détail, de cliquer, de revenir à la liste.
- Workspace `avis-clients` : **20 entrées Système sur 26**. La question #25 (3 points) est sans réponse depuis 6 jours et rien ne la signale.
- Les titres de mission sont tronqués dans la table (colonnes Tags, Code d'origine, Statut, Échéance).

## 1. Accueil « À traiter » (maquette 01)

**Route** : `/` devient « À traiter ». La Bibliothèque passe sur sa propre route (proposer `/library` dans le plan ; aucune compatibilité d'URL à garder, l'app n'a qu'un utilisateur).

**Navigation** : nouvelle entrée en tête de sidebar, « À traiter », avec un compteur = missions à valider + questions ouvertes + mes brouillons. Le bouton « Rechercher » (Ctrl K) monte dans la sidebar et cherche partout (contextes, missions, workspaces). S'il n'existe pas encore de recherche globale, garder Ctrl K sur la recherche actuelle et le signaler.

**Sections, dans cet ordre** (une section vide est masquée) :

1. **Missions à valider** : compteur, pastille d'urgence si une expire sous 72 h (« expirent dans 3 j » = la plus proche). Les 4 plus prioritaires (tri priorité puis expiration), chacune avec case à cocher, priorité, titre complet (jamais tronqué : retour à la ligne), tags, portée, auteur, boutons « Aperçu » (ouvre l'écran Missions sur cette mission) et « Valider ». Barre d'en-tête : « Tout sélectionner », et « Valider le lot (N)… » quand toutes les missions à valider appartiennent au même lot (confirmation obligatoire). Lien « Voir les N autres dans Missions ».
2. **Questions des sessions** : questions ouvertes (sans réponse, voir §3) de tous les workspaces dont je suis membre, la plus ancienne d'abord, avec workspace, numéro, auteur et ancienneté (« sans réponse depuis 6 j »). Bouton « Répondre point par point » vers le workspace, ancré sur la question.
3. **Brouillons à publier** : mes contextes en brouillon, avec ce qui bloque la publication (« Note de version manquante », secret détecté…). Bouton « Reprendre » vers l'éditeur.

**Colonne de droite** « Ça avance sans toi » : missions prêtes, en cours, workspaces ouverts, commande `/mnemo:next` copiable. Encart « Connexion » : état du serveur MCP et prochaine expiration de jeton.

**États** : chargement (squelettes par section, chaque section charge indépendamment), erreur par section (les autres restent utilisables), vide global : « Rien à traiter. Les sessions avancent seules. » avec un lien vers Missions. Temps réel : les invalidations `missions`, `workspaces`, `journal`, `contexts` rafraîchissent les sections concernées.

## 2. Missions : liste + aperçu (maquettes 02 et 03)

**Disposition** : deux volets. À gauche la liste, à droite l'aperçu de la mission sélectionnée. Sous 1100 px, l'aperçu passe sous la liste (ou en panneau plein écran avec retour) ; le choix va dans le plan.

**Onglets** : À valider · Prêtes · En cours · Archivées (+ Toutes si utile). L'onglet À valider est mis en avant (couleur `warn`) tant qu'il n'est pas vide. Les filtres existants (Tags, Repo, Lot) et le tri restent, au-dessus de la liste. L'URL garde l'onglet, les filtres **et la mission sélectionnée** (`?mission=<slug>`), pour qu'un rechargement ou un lien retombe au même endroit.

**Ligne de liste** : case à cocher, priorité, titre complet sur 2 lignes maximum (jamais tronqué sur une ligne), ligne méta (tags · repo · échéance). L'état du code d'origine (« à jour » ou « N fichiers modifiés ») passe dans l'aperçu, et en méta seulement s'il n'est pas à jour (alerte). Ligne sélectionnée : fond `accent-soft` + liseré accent à gauche.

**Aperçu** : statut, portée, échéance, code d'origine ; titre ; actions **« Valider et passer à la suivante »** (primaire), « Modifier », « Rejeter… » (confirmation, comme aujourd'hui) ; résumé de la mission (Constat / Objectif) puis « Lire le prompt complet » (dépliable, ou lien vers le détail actuel, qui reste accessible). Scan, auteur, lot. Le prompt est une donnée non fiable : même rendu sanitisé qu'aujourd'hui.

**Validation en lot** : dès qu'une case est cochée, la barre au-dessus de la liste affiche « N sélectionnée(s) » et « Valider la sélection ». Chaque validation reste l'action humaine gardée existante (`POST /api/missions/{slug}/validate` avec `expectedUpdatedAt`). Les validations partent une par une ; à la fin, un résumé : « 3 validées, 1 a changé depuis : à revoir » (la mission en conflit reste cochée et sélectionnée). Pas de nouvel endpoint sauf si le plan démontre un besoin (atomicité, performance).

**Clavier** (actif seulement quand le focus n'est pas dans un champ de saisie) : J / K ou flèches = mission suivante / précédente, X = cocher, V = valider la mission affichée, E = modifier, Entrée = ouvrir le détail complet, Échap = vider la sélection. Rappel discret des raccourcis sous l'aperçu. Réutiliser `ui/lib/rovingIndex.ts`.

**Accessibilité** : la liste est une `listbox` ou une liste de boutons avec `aria-selected`/`aria-current`, les cases ont un nom accessible (« Sélectionner : <titre> »), annonce `aria-live` après chaque validation (« Mission validée. Suivante : <titre> »). Après validation, le focus va sur la mission suivante ; s'il n'y en a plus, sur le message vide « Plus rien à valider. Les sessions peuvent prendre les missions prêtes. »

## 3. Workspace : questions en tête, journal compact (maquette 04)

**Questions ouvertes** : nouvelle notion. Une question est **ouverte** tant qu'aucune entrée du même workspace n'y répond. Modèle proposé (à valider dans le plan) : champ facultatif `replyTo: number | null` (le `seq` de la question) sur `WorkspaceEntry`, accepté à l'écriture pour `decision` et `note`, refusé s'il ne désigne pas une question du même workspace. « Ouverte » est dérivé (fonction pure du domaine, testée), jamais stocké.

- Section « Questions ouvertes » en tête de la colonne principale, avec la pastille « N sans réponse depuis X j » et un lien « N questions résolues ».
- **Réponse point par point** : si le corps de la question contient des points numérotés (`1)`, `1.`, `2)`…), afficher chaque point avec son propre champ de réponse. Sinon, un seul champ. Le découpage est une fonction pure testée (cas : aucun point, points inline sur une ligne comme dans #25, points sur plusieurs lignes, numéros non consécutifs).
- « Publier comme Décision » crée **une** entrée `decision` avec `replyTo` = la question et un corps « 1. … / 2. … / 3. … » (points sans réponse omis, au moins un requis). « Marquer résolue sans répondre » crée une `note` courte avec `replyTo` (confirmation).
- Les sessions voient la réponse : le résumé injecté (`digest`) et les entrées renvoyées par le MCP indiquent « Réponse à #25 ». Le scan des secrets s'applique aux réponses comme aux autres entrées.

**Journal** :
- Filtres en puces : « Échanges » (tout sauf système, actif par défaut), Décisions, Questions ; case « Afficher le système (N) » décochée par défaut. Préférence dans l'URL (`?system=1`).
- Une ligne par entrée : `#seq`, type, auteur, texte sur 2 lignes maximum, ancienneté. Clic ou Entrée = déplier le texte complet et les fichiers. Les alertes système critiques (écriture bloquée par un hook) restent visibles même quand le système est masqué.
- Composeur sur une ligne en haut du journal : champ, choix du type en boutons radio (Note / Décision / Question, plus de `<select>`), Publier. « Publié en tant que … · scan des secrets avant envoi » en aide sous le champ au focus.

**Bandeau d'inactivité** : quand le statut dérivé est `inactive` (7 j sans activité), bandeau « Aucune activité depuis N jours. Le travail est fini ? » avec « Garder ouvert » (masque le bandeau 7 jours, stockage local) et « Fermer le workspace » (action existante, avec sa confirmation). « Fermer le workspace » quitte l'en-tête pour le menu « … ».

**Colonne de droite** : « Rejoindre depuis Claude Code », Sessions (puces, « N active(s) sur M », dernière activité), Zones réservées. Les explications longues passent en infobulle ou en lien d'aide.

## 4. Correctifs mineurs (sans maquette)

1. **Éditeur** : « Publier » ne doit jamais être grisé sans raison visible. Au clic (ou au survol/focus), afficher ce qui manque (« Ajoute une note de version ») et y amener le focus. Le libellé de la case « Publier comme modèle réutilisable » est collé à son aide : les séparer.
2. **Connexion MCP** : « Révoquer » devient un bouton secondaire (texte `danger`), avec confirmation. Les 3 étapes de mise en route passent en haut de la page, avant le formulaire.
3. **Détail d'un contexte** : retirer le bloc « Connecter le serveur » (CLI / .mcp.json), redondant avec la page Connexion MCP ; garder la mention et l'URI, plus un lien « Configurer Claude Code ».
4. **Bibliothèque** : la colonne Titre doit primer (titre sur 2 lignes plutôt que tronqué). Collection et portée passent en méta sous le titre ; Tokens et Version restent mais plus étroites.

## 5. Critères d'acceptation transverses

- Aucune couleur en dur hors `_tokens.scss` (test d'architecture existant). Aucun nouveau composant si un composant de `ui/components/` convient.
- Chaque port modifié est couvert par la suite de contrat unique (in-memory **et** HTTP). Les fixtures reproduisent les états des maquettes (10 missions à valider dans un même lot, une question à 3 points sans réponse depuis 6 j, 20 entrées système) et `?mock=` couvre vide / chargement / erreur pour l'accueil.
- Tests de composants : sections de l'accueil (nominal, vide, erreur d'une section), validation unitaire + suivante, validation en lot avec un conflit, raccourcis clavier ignorés dans un champ, découpage des points, publication d'une réponse, système masqué par défaut.
- Navigation clavier complète, focus visible, annonces `aria-live`, contraste AA en clair et en sombre.
