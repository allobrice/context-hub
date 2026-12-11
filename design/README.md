# design/ : kits de design de Mnémosyne

Références de design produites hors du code (Claude Design). **Lecture seule** : jamais modifiées, jamais importées dans le bundle. Pour s'en servir, copier le fichier (tracé, image) dans l'app. Le dossier est exclu d'ESLint (ignoré, import interdit), de Prettier et de l'image Docker, et le serveur Vite refuse de le servir (`server.fs.deny`).

| Kit           | Rôle                                                                                                                  | Date             | Statut                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------- |
| `ui-v1/`      | UI v1 (ex `design-kit/`) : `SPEC.md` (domaine, design system, écrans, Workspaces, Missions), maquettes, tokens         | 23/11/2026       | Référence historique de la v1   |
| `brand/`      | Identité (ex `brand-kit/`) : marque, logotype, couleurs, SVG et PNG                                                    | 10/12/2026       | Identité en vigueur             |
| `ux-refonte/` | Refonte UX : accueil « À traiter », Missions en liste + aperçu, détail d'un workspace (`SPEC-UX.md`, maquettes 01-04) | 11/12/2026       | En cours                        |

`ux-refonte/SPEC-UX.md` prime sur `ui-v1/SPEC.md` pour l'accueil, Missions et le détail d'un workspace ; le reste de `ui-v1/SPEC.md` reste valable.
