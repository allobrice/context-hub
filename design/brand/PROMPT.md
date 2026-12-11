# Prompt Claude Code : intégrer le logo de Mnémosyne

À coller dans Claude Code, lancé à la racine du repo, après avoir copié le dossier `design/brand/` à la racine.

---

# Mission
Intégrer l'identité visuelle de Mnémosyne (logo, piste B2 « les neuf Muses reliées au hub ») dans l'UI web (`apps/web`) et dans le plugin Claude Code (`packages/claude-plugin`). Aujourd'hui l'UI affiche un monogramme texte « ch » dans la sidebar et un favicon « ch » : ce sont des restes de Context Hub à remplacer.

# Références (à lire avant de planifier)
- `design/brand/README.md` : règles d'usage (variante par taille, couleurs, géométrie, logotype, interdits). **Source de vérité.**
- `design/brand/svg/*.svg` : tracés exacts. Reprends la géométrie de `mark-rays-light.svg` et `mark-dots-light.svg` à l'identique.
- `design/brand/png/*.png` : ouvre-les avec l'outil Read pour voir le rendu attendu.
- `CLAUDE.md`, `apps/web/CLAUDE.md` : règles du repo (exports nommés, pas de `as`, pas de couleur en dur hors tokens, etc.).

`design/brand/` est en lecture seule, comme `design/ui-v1/` : ne le modifie pas, ne l'importe pas dans le bundle. Ajoute-le aux mêmes exclusions que `design/ui-v1/` (`.prettierignore`, ignores et `no-restricted-imports` d'`eslint.config.js`), puis **copie** les fichiers nécessaires à leur place définitive.

# Mode de travail
1. **Commence en plan mode.** Ne modifie rien avant que j'aie validé ton plan (fichiers touchés, composant, tests).
2. Une étape à la fois. À la fin de chaque étape : `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert (relance seulement le paquet touché pendant les corrections), résumé de 5 lignes maximum, puis stop pour validation.
3. Si un point est ambigu, ou si le code contredit `design/brand/README.md`, pose-moi la question.

# Skills à utiliser (plugin frontend-toolkit)
Charge chaque skill avec l'outil Skill au moment indiqué et applique ses règles :
| Skill | Quand |
|---|---|
| `frontend-toolkit:auditing-architecture` | Plan : emplacement du composant (`ui/components/`), aucune dépendance nouvelle entre couches ou paquets |
| `frontend-toolkit:developing-typescript` | Props du composant (union de variantes, `size` numérique) |
| `frontend-toolkit:developing-scss` | Tokens de marque et styles de la sidebar et du login |
| `frontend-toolkit:writing-clean-code` | En continu, et en revue des fichiers modifiés à la fin de chaque étape |
| `frontend-toolkit:auditing-performance` | Étape finale : SVG inline léger, pas d'asset bloquant, favicon et apple-touch-icon bien servis |

Liste aussi les **agents** du plugin frontend-toolkit (`/agents`). S'il en existe un pour React, l'UI ou l'accessibilité, délègue-lui la revue de l'étape 2 et de l'étape 3, en lui passant `design/brand/README.md`. S'il n'y en a pas, fais la revue toi-même et dis-le.

# Étapes

## 1. Tokens de marque
Dans `apps/web/src/ui/styles/base/_tokens.scss`, pour `[data-theme='light']` et `[data-theme='dark']` :
- `--brand-mark-fg` : clair `#172433`, sombre `#f2f8ff` (ou `var(--fg)` si le rendu est équivalent, à toi de vérifier et de me dire lequel tu retiens) ;
- `--brand-mark-accent` : clair `#ff3c74`, sombre `#ff6b95`.
Le test `tests/architecture/no-hardcoded-colors.test.ts` doit rester vert : ces valeurs vivent uniquement dans `_tokens.scss`.

## 2. Composant `BrandMark`
`apps/web/src/ui/components/BrandMark/` (`BrandMark.tsx`, `BrandMark.module.scss`, `BrandMark.test.tsx`, export nommé, ajouté à l'index des composants s'il existe) :
- SVG inline, `viewBox="0 0 64 64"`, géométrie identique à `design/brand/svg/mark-rays-light.svg`.
- Props : `size: number` (px), `variant?: 'rays' | 'dots'` (par défaut : `'rays'` si `size >= 24`, sinon `'dots'`), `label?: string`.
- Couleurs : `fill` / `stroke` sur `var(--brand-mark-fg)` et `var(--brand-mark-accent)`, via le module SCSS (aucune couleur en dur dans le TSX).
- Accessibilité : décoratif par défaut (`aria-hidden="true"`, `focusable="false"`) ; avec `label`, `role="img"` et `aria-label`.
- Tests : variante auto selon la taille (16 → points, 28 → rayons), variante forcée, `aria-hidden` par défaut, `role="img"` avec `label`.
- Ajoute une entrée dans la galerie de dev (`ui/app/dev/ComponentGallery.tsx`) : les deux variantes à 16, 28, 48 et 96 px.

## 3. Intégration dans l'UI
- **Sidebar** (`ui/app/layout/Sidebar.tsx`) : remplace `<span className={styles.logo}>ch</span>` par `<BrandMark size={28} />`. Retire la tuile (`background`, `border-radius`, police mono) de `.logo` dans `Sidebar.module.scss`. Le lien garde son nom accessible via « Mnémosyne » déjà présent. Mets à jour les tests qui cherchaient « ch ».
- **Login** (`ui/features/login/LoginPage.tsx`) : ajoute `<BrandMark size={48} />` au-dessus du `<h1>` « Mnémosyne », décoratif. Vérifie l'espacement avec les tokens existants.
- Vérifie qu'aucun autre « ch » de monogramme ne traîne (`grep` sur `apps/web`).

## 4. Favicon et icônes navigateur
- Remplace `apps/web/public/favicon.svg` par `design/brand/svg/favicon.svg` (variante points : l'onglet fait 16 px).
- Copie `design/brand/png/apple-touch-icon.png` dans `apps/web/public/` et ajoute `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />` dans `apps/web/index.html`.
- Vérifie que le `Caddyfile` et la Content-Security-Policy servent bien ces deux fichiers (`img-src 'self'`), et que le `Dockerfile` les embarque (dossier `public/` de Vite).

## 5. Plugin Claude Code
- Copie `design/brand/png/plugin-icon.png` en `packages/claude-plugin/icon.png` et ajoute `"icon": "./icon.png"` dans `.claude-plugin/plugin.json`.
- Attention : d'après la doc du manifeste (https://code.claude.com/docs/en/plugins/manifest-reference), Claude Code **ignore** ce champ, seul l'annuaire d'Anthropic le lit. Lance `claude plugin validate packages/claude-plugin` : si ta version signale `icon` comme champ inconnu, retire-le et garde seulement le fichier. Vérifie que les tests du plugin (`packages/claude-plugin/tests/`) passent toujours, notamment le test d'architecture et toute liste de fichiers publiés.

## 6. README
Si le `README.md` racine a un titre, ajoute la marque devant, en clair/sombre :
```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/mark-rays-dark.svg">
  <img src="apps/web/public/brand/mark-rays-light.svg" alt="" width="48" height="48">
</picture>
```
(copie d'abord les deux SVG dans `apps/web/public/brand/` ; ne pointe jamais vers `design/brand/`).

## 7. Vérification finale
- `pnpm -r typecheck && pnpm -r lint && pnpm -r test` au vert.
- Si un navigateur de capture est disponible : lance `pnpm dev`, fais une capture de la sidebar et du login en clair et en sombre à 1440 px, et compare avec `design/brand/png/` et le canevas (lien dans `design/brand/README.md`). Sinon, liste ce que tu n'as pas pu vérifier.
- Audit final avec `frontend-toolkit:auditing-performance` et `frontend-toolkit:writing-clean-code` sur les fichiers modifiés.
- Commit sur une branche `feat/brand-logo`, un commit par étape, puis résumé.
