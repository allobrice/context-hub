# design/ux-refonte : refonte UX de Mnémosyne (accueil « À traiter », Missions, Workspace)

Kit d'implémentation des trois propositions validées par Brice le 11/12/2026. À poser dans `design/ux-refonte/`, à côté de `design/ui-v1/` (ex `design-kit/`) et `design/brand/` (ex `brand-kit/`). Lecture seule, jamais importé dans le bundle.

Canevas de référence (Claude Design) : https://claude.ai/artifact/TvsZ2UQH4TwN7sgsARbMHj

## Principe

Le style visuel ne change pas : mêmes tokens (`apps/web/src/ui/styles/base/_tokens.scss`), Inter et JetBrains Mono, accent bleu. Ce sont les **parcours** qui changent. L'UI est aujourd'hui rangée par objet (Bibliothèque, Workspaces, Missions). Or le travail humain, c'est de **décider** : valider des missions, répondre aux questions des sessions, publier des brouillons. Ces décisions doivent remonter seules.

## Contenu

| Chemin | Rôle |
|---|---|
| `SPEC-UX.md` | **Source de vérité** de ces trois écrans : comportements, états, règles, critères d'acceptation. Prime sur `design/ui-v1/SPEC.md` pour ces écrans. |
| `PROMPT.md` | Prompt à coller dans Claude Code |
| `maquettes/png/*.png` | Rendu attendu à 1440 px (ouvrir avec l'outil Read) |
| `maquettes/html/*.html` | Maquettes statiques : markup, espacements, libellés, tracés SVG exacts |
| `sources/*.dc.html` | Sources Claude Design (logique d'état de la liste des missions dans `renderVals()`) |

| Maquette | Écran | État |
|---|---|---|
| `01-a-traiter` | Accueil « À traiter » | nominal |
| `02-missions-apercu` | Missions, onglet À valider | une mission sélectionnée, aperçu à droite |
| `03-missions-selection-en-lot` | Missions, onglet À valider | 3 missions cochées, barre d'action en lot |
| `04-workspace-questions` | Détail d'un workspace | question ouverte en tête, réponse point par point, système masqué |

Les données des maquettes viennent de l'usage réel (missions « perf déconnecté », workspace `avis-clients`). `[Texte entre crochets]` = contenu non connu au moment de la maquette.
