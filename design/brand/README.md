# brand-kit : identité de Mnémosyne

Kit d'intégration du logo, piste **B2 « les neuf Muses reliées au hub »** : huit points autour d'un centre en accent, reliés par des rayons fins. Le centre est le hub, les points sont les sessions qu'il sert.

Canevas de référence (Claude Design) : https://claude.ai/artifact/Few83RopNuqHJFVQjkAaA7

À poser à la racine du repo, à côté de `design/ui-v1/`. Lecture seule, jamais importé dans le bundle.

## Règles d'usage

| Taille affichée | Variante | Pourquoi |
|---|---|---|
| 24 px et plus | **rayons** (B2, la marque principale) | Les rayons se lisent dès 24 à 28 px |
| moins de 24 px | **points** (B1, repli) | À 16 px les rayons deviennent de la bouillie |

- Grille 64 × 64. Points r = 5,5 aux positions 15 / 32 / 49 ; centre r = 8 ; rayons épaisseur 3,5, opacité 0,6, extrémités rondes.
- Deux couleurs : le neutre (le texte de l'UI) et l'accent de marque.
  - Clair : neutre `#172433`, accent `#ff3c74`.
  - Sombre : neutre `#f2f8ff`, accent `#ff6b95` (un cran plus clair pour garder le contraste sur fond sombre).
- Logotype : la marque suivie de « Mnémosyne » en Inter 600, interlettrage -0,02 em, texte de hauteur ≈ 0,7 × la marque. Identifiant technique : `mnemo` en JetBrains Mono 600.
- Zone de réserve : un quart de la largeur de la marque tout autour.
- Interdits : déformer, recolorer les points en accent, mettre les rayons à pleine opacité (la marque devient un astérisque), ajouter un dégradé.

## Contenu

| Fichier | Usage |
|---|---|
| `svg/mark-rays-light.svg`, `svg/mark-rays-dark.svg` | Marque B2 sur fond clair / sombre (docs, README) |
| `svg/mark-dots-light.svg`, `svg/mark-dots-dark.svg` | Repli B1 sous 24 px |
| `svg/favicon.svg` | Favicon d'onglet (B1 en tuile, bascule clair/sombre avec `prefers-color-scheme`) |
| `svg/tile-rays-square.svg`, `svg/tile-rays-rounded.svg` | Sources des PNG |
| `png/apple-touch-icon.png` | 180 × 180, tuile pleine (iOS arrondit lui-même) |
| `png/plugin-icon.png` | 512 × 512, icône du plugin `mnemo` |
| `png/mark-rays-*-512.png` | Marque en PNG transparent (slides, Slack, docs) |
| `PROMPT.md` | Prompt Claude Code pour intégrer tout ça dans l'app |
