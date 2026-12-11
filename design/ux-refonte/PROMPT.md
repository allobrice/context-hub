# Prompt Claude Code : refonte UX (À traiter, Missions, Workspace)

À coller dans Claude Code, lancé à la racine du repo, après avoir copié ce kit dans `design/ux-refonte/`.

---

# Mission
Implémenter la refonte UX décrite dans `design/ux-refonte/` : un nouvel écran d'accueil « À traiter », l'écran Missions en liste + aperçu avec validation rapide et en lot, et le détail d'un workspace avec les questions ouvertes en tête et un journal compact. Plus 4 correctifs mineurs. Le style visuel ne change pas (tokens existants) ; ce sont les parcours qui changent. Priorité absolue : une très bonne expérience utilisateur, avant l'esthétique.

# Références (à lire avant de planifier)
- `design/ux-refonte/README.md` : contenu du kit et correspondance maquette ↔ écran ↔ état.
- `design/ux-refonte/SPEC-UX.md` : **source de vérité** pour ces écrans (comportements, états, règles, critères d'acceptation). Elle prime sur `design/ui-v1/SPEC.md` pour ces écrans ; le reste de `design/ui-v1/SPEC.md` reste valable.
- `design/ux-refonte/maquettes/png/*.png` : rendu attendu à 1440 px. Ouvre-les avec l'outil Read avant d'implémenter un écran.
- `design/ux-refonte/maquettes/html/*.html` : markup, espacements et libellés exacts.
- `design/ux-refonte/sources/Missions.dc.html` : logique d'état de la liste (sélection, cases, validation) dans `renderVals()`.
- `CLAUDE.md`, `apps/web/CLAUDE.md`, `apps/server/CLAUDE.md` : règles du repo (couches, contrat OpenAPI, suite de contrat unique, interdits).

# Étape préalable : regrouper les kits sous `design/`
Avant le plan de la refonte, en **commit séparé** (`chore: regroupe les kits de design sous design/`) :
1. `git mv design-kit design/ui-v1` et `git mv brand-kit design/brand` (le kit de la refonte est déjà dans `design/ux-refonte/`).
2. Mets à jour toutes les références (`git grep -n -E "design-kit|brand-kit"` : environ 46 occurrences dans 18 fichiers, dont `CLAUDE.md`, `apps/web/CLAUDE.md`, les README, `ROADMAP.md`, `eslint.config.js`, `.prettierignore`, `.dockerignore`, `apps/web/vite.config.ts`, les commentaires des composants et des tokens, et les tests d'architecture `apps/server/tests/architecture/docker.test.ts` et `legacy-name.test.ts`). Ne modifie pas le contenu des kits eux-mêmes, sauf leurs chemins internes s'ils se citent.
3. Remplace les exclusions par kit par une seule règle sur `design/**` (Prettier, ESLint ignores et `no-restricted-imports`, `server.fs.deny` de Vite, `.dockerignore`, tsconfig si concerné).
4. Ajoute `design/README.md` : une ligne par kit (rôle, date, statut : `ui-v1` = référence historique de la v1, `brand` = identité, `ux-refonte` = en cours), et la règle « lecture seule, jamais importé dans le bundle ».
5. Gate au vert, puis stop pour validation.

Tout `design/` est en lecture seule : ne le modifie pas (hors l'étape ci-dessus), ne l'importe pas. Ajoute dans `apps/web/CLAUDE.md` une ligne : « `design/ux-refonte/SPEC-UX.md` prime sur `design/ui-v1/SPEC.md` pour l'accueil, Missions et le détail d'un workspace ».

# Mode de travail
1. **Commence en plan mode.** Ne modifie rien avant que j'aie validé ton plan.
2. Une phase à la fois. À la fin de chaque phase : `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert (pendant les corrections, ne relance que ce qui a échoué), résumé de 5 lignes maximum, puis **stop** pour validation.
3. Pour chaque écran : relis les PNG, implémente, puis compare. Si un navigateur de capture est disponible, capture à 1440 px en clair et en sombre (`?mock=` pour les états) et compare au PNG ; sinon, liste les écarts connus.
4. Si un point est ambigu, si une maquette contredit `SPEC-UX.md`, ou si le code existant rend une règle coûteuse, pose-moi la question au lieu de trancher.

# Plugin frontend-toolkit : skills et agents
**Skills** : charge chacun avec l'outil Skill au moment indiqué et applique ses règles ; elles priment sur tes habitudes.
| Skill | Quand |
|---|---|
| `frontend-toolkit:auditing-architecture` | Phase 0 (couches, ports, place des fonctions pures), puis audit final |
| `frontend-toolkit:developing-typescript` | Phase 1 (`replyTo`, types dérivés, schémas Zod) et chaque nouveau type |
| `frontend-toolkit:developing-scss` | Phases 2 à 5, pour chaque composant stylé (tokens uniquement) |
| `frontend-toolkit:writing-clean-code` | En continu, et en revue des fichiers modifiés à la fin de chaque phase |
| `frontend-toolkit:auditing-performance` | Phase 6 (rendus de la liste des missions, requêtes de l'accueil, lazy loading des routes) |

**Agents** : avant le plan, liste les agents du plugin frontend-toolkit (`/agents`) et donne-moi, dans le plan, lequel tu utilises à quelle phase. Attendu au minimum, s'ils existent :
- un agent de revue d'architecture ou de code → revue de fin des phases 1 et 6 ;
- un agent UI/UX ou accessibilité → revue de chaque écran (phases 2, 3, 4), avec `design/ux-refonte/SPEC-UX.md` et les PNG en entrée ;
- un agent de tests → couverture des critères d'acceptation de `SPEC-UX.md` §5.
Passe à chaque agent le chemin des fichiers modifiés et la section de `SPEC-UX.md` concernée, jamais un résumé de ta propre conclusion. S'il manque un agent pour un rôle, fais la revue toi-même et dis-le.

# Phases
0. **Plan** (`auditing-architecture`) → stop. Il doit trancher, avec une recommandation pour chaque point :
   - routes : `/` = À traiter, et la nouvelle route de la Bibliothèque ;
   - modèle « question ouverte » (`replyTo` sur `WorkspaceEntry`, ou mieux s'il y a lieu) : migration Drizzle, schémas, OpenAPI, MCP, digest ;
   - source de l'accueil : composer les requêtes existantes ou ajouter au port `OverviewRepository` (compteurs de la sidebar) ;
   - validation en lot : boucle sur l'action gardée existante, ou endpoint dédié (justifier) ;
   - affichage de l'aperçu des missions sous 1100 px.
1. **Domaine + serveur** : `replyTo`, fonction pure « questions ouvertes », découpage des points d'une question (`packages/domain`, tests à côté), migration, routes, MCP (`digest` et entrées : « Réponse à #N »), `pnpm --filter @mnemo/web api:generate`, ports et adapters web (in-memory + HTTP), suite de contrat, fixtures (états des maquettes). Sécurité : `replyTo` limité au même workspace et à une question ; le scan des secrets s'applique aux réponses ; le corps reste une donnée non fiable partout. → stop
2. **Missions** : liste + aperçu, sélection dans l'URL, « Valider et passer à la suivante », validation en lot avec résumé des conflits, raccourcis clavier, annonces `aria-live`. Maquettes 02 et 03. → stop
3. **Workspace** : questions ouvertes en tête, réponse point par point, journal compact et filtres, système masqué par défaut (alertes critiques toujours visibles), composeur en une ligne, bandeau d'inactivité, colonne de droite allégée. Maquette 04. → stop
4. **Accueil « À traiter »** : route, entrée de sidebar avec compteur, trois sections, colonne « Ça avance sans toi », états par section, temps réel. Maquette 01. → stop
5. **Correctifs mineurs** : `SPEC-UX.md` §4 (éditeur, Connexion MCP, détail d'un contexte, Bibliothèque). → stop
6. **Audit final** : agents de revue, `auditing-architecture`, `auditing-performance`, `writing-clean-code` sur les fichiers modifiés ; captures clair/sombre de chaque écran ; mise à jour de `apps/web/CLAUDE.md` (routes, notions nouvelles, `?mock=`).

# Git
Une branche par phase à partir de `main` (`feat/ux-missions`, etc.) ou une branche `feat/ux-refonte` avec un commit par phase : propose l'option dans le plan. Messages de commit en français, comme l'historique.
