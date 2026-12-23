/**
 * Missions de démo, partagées par le seed du serveur et l'adapter in-memory du front. Dates relatives
 * à `DEMO_NOW` (« expire dans 13 j », « réservée depuis 18 min »). Trois lots :
 * - « Audit perf · page d'accueil Nuxt » (maquettes 31 à 39), créé par la session perf-1 de Brice,
 *   avec une mission par statut affiché dans la file ;
 * - « Migration auth · sessions Nitro », rattaché au workspace `migration-auth`, avec des prérequis :
 *   le contrat (terminé) précède l'API (en cours), le web (débloqué) et iOS (en attente de l'API) ;
 * - « Perf déconnecté » (refonte UX) : 10 missions à valider qui expirent dans 3 jours.
 */
import type { SessionRef } from '../sessions/session.ts'
import {
  MISSION_EXPIRY_MS,
  type Mission,
  type MissionCore,
  type MissionEvent,
  type MissionEventActor,
  type MissionEventType,
} from '../missions/types.ts'
import type { MissionPrerequisite } from '../missions/dependencies.ts'
import { MISSION_EVENT_DETAILS } from '../missions/eventDetails.ts'
import { NUXT4_CONTEXT_ID } from './contexts.ts'
import { DEMO_NOW } from './now.ts'
import { DEMO_USERS, MIGRATION_AUTH_ID } from './workspaces.ts'

export interface MissionFixture {
  readonly mission: Mission
  /** Journal du cycle de vie, du plus ancien au plus récent. */
  readonly events: readonly MissionEvent[]
  /** Slugs des prérequis : missions du même lot, déclarées avant celle-ci. */
  readonly dependsOn: readonly string[]
}

const NOW_MS = Date.parse(DEMO_NOW)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

/** Date ISO UTC, `ms` millisecondes avant `DEMO_NOW` (négatif : après). */
function ago(ms: number): string {
  return new Date(NOW_MS - ms).toISOString()
}

const FRONT = 'allovoisins/front'
const API = 'allovoisins/api'
const IOS = 'allovoisins/ios'
export const AUDIT_BATCH_ID = 'audit-perf-home-2026-11'
export const AUDIT_COMMIT = 'a41c9e2'
const AUDIT_LABEL = 'Audit perf · page d’accueil Nuxt'
/** Création du lot : la veille (« expire dans 13 j »). */
const AUDIT_AT = 21 * HOUR

function session(
  user: keyof typeof DEMO_USERS,
  sessionLabel: string,
  repo: string = FRONT,
): SessionRef {
  return { userId: DEMO_USERS[user].id, userName: DEMO_USERS[user].name, sessionLabel, repo }
}

const PERF_1 = session('brice', 'perf-1')
const WEB_2 = session('camille', 'web-2')
const BRICE = { userId: DEMO_USERS.brice.id }

/** Lot d'origine : libellé, session qui l'a créé, workspace rattaché. */
interface Lot {
  readonly label: string
  readonly batchId: string
  readonly session: SessionRef
  readonly commit: string
  readonly workspaceId: string | null
}

const AUDIT_LOT: Lot = {
  label: AUDIT_LABEL,
  batchId: AUDIT_BATCH_ID,
  session: PERF_1,
  commit: AUDIT_COMMIT,
  workspaceId: null,
}

/** Prompt de la maquette 35 (« Lazy-load du carrousel de la home »). */
export const LCP_PROMPT = [
  '## Objectif',
  '',
  'Faire passer le LCP mobile de la page d’accueil sous 2,5 s en retardant le chargement du carrousel des catégories.',
  '',
  '## Constat',
  '',
  `Audit du 25 nov., commit \`${AUDIT_COMMIT}\`. LCP mobile (Lighthouse, Moto G Power, 4G lente) : **3,8 s**. L’élément LCP est la première image du carrousel. \`HomeCarousel.vue\` est importé de façon synchrone et charge 8 images en eager.`,
  '',
  '## Fichiers',
  '',
  '- `app/pages/index.vue`',
  '- `app/components/home/HomeCarousel.vue`',
  '- `nuxt.config.ts` (config `@nuxt/image`)',
  '',
  '## À faire',
  '',
  '1. Première image : `fetchpriority="high"`, préchargée ; les suivantes en `loading="lazy"`.',
  '2. Rendre le reste du carrousel en `LazyHomeCarousel` hors du viewport initial.',
  '',
  '## Critères d’acceptation',
  '',
  '- LCP mobile ≤ 2,5 s sur 3 mesures. Pas de CLS ajouté (≤ 0,05).',
  '- Tests du composant verts. Aucun changement visuel au-dessus de la ligne de flottaison.',
].join('\n')

/** Prompt court mais complet (gabarit §8.3). */
function templatePrompt(
  goal: string,
  finding: string,
  files: readonly string[],
  todo: string,
  acceptance: string,
): string {
  return [
    '## Objectif',
    '',
    goal,
    '',
    '## Constat',
    '',
    finding,
    '',
    '## Fichiers',
    '',
    ...files.map((file) => `- \`${file}\``),
    '',
    '## À faire',
    '',
    todo,
    '',
    '## Critères d’acceptation',
    '',
    `- ${acceptance}`,
  ].join('\n')
}

/** Autres axes de l'audit perf. */
function auditPrompt(
  goal: string,
  finding: string,
  files: readonly string[],
  todo: string,
): string {
  return templatePrompt(
    goal,
    `Audit du 25 nov., commit \`${AUDIT_COMMIT}\`. ${finding}`,
    files,
    todo,
    'Gain mesuré sur 3 passages Lighthouse mobile, sans régression visuelle.',
  )
}

interface Spec {
  readonly id: string
  readonly slug: string
  readonly title: string
  readonly summary: string
  readonly prompt: string
  readonly priority: MissionCore['priority']
  readonly tags: readonly string[]
  readonly files: readonly string[]
  /** Création, en ms avant `DEMO_NOW`. */
  readonly createdAgo: number
  readonly linkedContextIds?: MissionCore['linkedContextIds']
  readonly freshness?: MissionCore['freshness']
  /** Défaut : le lot de l'audit perf, sur le front. */
  readonly lot?: Lot
  readonly repo?: string
}

function core(spec: Spec, updatedAgo: number): MissionCore {
  const lot = spec.lot ?? AUDIT_LOT
  return {
    id: spec.id,
    slug: spec.slug,
    title: spec.title,
    summary: spec.summary,
    prompt: spec.prompt,
    priority: spec.priority,
    tags: spec.tags,
    scope: { kind: 'team', team: 'allovoisins' },
    origin: {
      label: lot.label,
      batchId: lot.batchId,
      session: lot.session,
      createdBy: lot.session.userId,
    },
    codeRef: { repo: spec.repo ?? FRONT, commit: lot.commit, files: spec.files },
    freshness: spec.freshness ?? null,
    linkedContextIds: spec.linkedContextIds ?? [],
    workspaceId: lot.workspaceId,
    suspicious: false,
    createdAt: ago(spec.createdAgo),
    batchedAt: null,
    expiresAt: ago(spec.createdAgo - MISSION_EXPIRY_MS),
    updatedAt: ago(updatedAgo),
  }
}

function event(
  mission: Pick<Mission, 'id' | 'slug' | 'title'>,
  type: MissionEventType,
  actor: MissionEventActor,
  atAgo: number,
  detail: string | null = null,
): MissionEvent {
  return {
    missionId: mission.id,
    missionSlug: mission.slug,
    missionTitle: mission.title,
    at: ago(atAgo),
    actor,
    type,
    detail,
  }
}

const OPEN = { claim: null, result: null, dropReason: null, closedAt: null } as const
const VALIDATED_AGO = AUDIT_AT - 14 * MINUTE
const VALIDATION = { by: 'brice', at: ago(VALIDATED_AGO) }

const LCP: Spec = {
  id: 'mission-perf-lcp-carrousel',
  slug: 'perf-lcp-carrousel',
  title: 'Lazy-load du carrousel de la home',
  summary: 'LCP mobile 3,8 s : l’image du carrousel est l’élément LCP et bloque le rendu',
  prompt: LCP_PROMPT,
  priority: 'P1',
  tags: ['perf', 'lcp', 'nuxt'],
  files: ['app/pages/index.vue', 'app/components/home/HomeCarousel.vue', 'nuxt.config.ts'],
  createdAgo: AUDIT_AT - 4 * MINUTE,
  linkedContextIds: [NUXT4_CONTEXT_ID],
}

const FONTS: Spec = {
  id: 'mission-perf-fonts',
  slug: 'perf-precharger-polices',
  title: 'Précharger TT Chocolates et passer en font-display: swap',
  summary: 'FOIT de 600 ms sur la home, police chargée tardivement par le CSS',
  prompt: auditPrompt(
    'Supprimer le FOIT de la page d’accueil.',
    'FOIT de 600 ms : la police TT Chocolates est découverte tardivement par le CSS.',
    ['app/assets/styles/fonts.scss', 'nuxt.config.ts'],
    'Précharger la police (`<link rel="preload">`) et passer en `font-display: swap`.',
  ),
  priority: 'P1',
  tags: ['perf', 'fonts'],
  files: ['app/assets/styles/fonts.scss', 'nuxt.config.ts'],
  createdAgo: AUDIT_AT - 5 * MINUTE,
}

const VENDOR: Spec = {
  id: 'mission-perf-vendor',
  slug: 'perf-decouper-chunk-vendor',
  title: 'Découper le chunk vendor (lodash, dayjs)',
  summary: 'Chunk vendor de 412 ko gzip chargé sur toutes les pages',
  prompt: auditPrompt(
    'Réduire le JavaScript chargé sur toutes les pages.',
    'Le chunk vendor pèse 412 ko gzip (lodash complet, dayjs et ses locales).',
    ['nuxt.config.ts', 'app/utils/dates.ts', 'app/utils/collections.ts'],
    'Importer lodash par fonction, ne charger que la locale `fr` de dayjs, découper le chunk.',
  ),
  priority: 'P2',
  tags: ['perf', 'bundle'],
  files: ['nuxt.config.ts', 'app/utils/dates.ts', 'app/utils/collections.ts'],
  createdAgo: AUDIT_AT - 6 * MINUTE,
  freshness: {
    checkedAt: ago(2 * HOUR),
    changedFiles: ['app/utils/dates.ts', 'app/utils/collections.ts'],
    checkedBy: WEB_2,
  },
}

const FOOTER: Spec = {
  id: 'mission-perf-footer',
  slug: 'perf-hydratation-footer',
  title: 'Hydratation différée du footer',
  summary: 'Le footer hydrate 38 composants inutiles au premier rendu',
  prompt: auditPrompt(
    'Ne plus hydrater le footer au premier rendu.',
    'Le footer hydrate 38 composants inutiles au premier rendu (TBT + 120 ms).',
    ['app/components/layout/AppFooter.vue'],
    'Passer le footer en composant lazy, hydraté à la visibilité.',
  ),
  priority: 'P2',
  tags: ['perf', 'hydration'],
  files: ['app/components/layout/AppFooter.vue'],
  createdAgo: AUDIT_AT - 7 * MINUTE,
}

const IMAGES: Spec = {
  id: 'mission-perf-images',
  slug: 'perf-images-avif',
  title: 'Servir les visuels de la home en AVIF',
  summary: 'Les visuels de la home pèsent 1,9 Mo en JPEG',
  prompt: auditPrompt(
    'Alléger les visuels de la page d’accueil.',
    'Les visuels de la home pèsent 1,9 Mo en JPEG, sans `srcset`.',
    ['app/components/home/HomeHero.vue'],
    'Servir les visuels en AVIF avec `@nuxt/image` et des `srcset` adaptés.',
  ),
  priority: 'P2',
  tags: ['perf', 'images'],
  files: ['app/components/home/HomeHero.vue'],
  createdAgo: AUDIT_AT - 8 * MINUTE,
}

const PREFETCH: Spec = {
  id: 'mission-perf-prefetch',
  slug: 'perf-prefetch-liens',
  title: 'Désactiver le prefetch des liens du menu',
  summary: 'Le menu précharge 14 pages au survol, sur mobile',
  prompt: auditPrompt(
    'Ne plus précharger les pages du menu sur mobile.',
    'Le menu précharge 14 pages au survol, ce qui consomme la bande passante mobile.',
    ['app/components/layout/AppMenu.vue'],
    'Désactiver `prefetch` sur les liens du menu en mobile.',
  ),
  priority: 'P3',
  tags: ['perf'],
  files: ['app/components/layout/AppMenu.vue'],
  createdAgo: AUDIT_AT - 9 * MINUTE,
}

function created(spec: Spec): MissionEvent {
  return event(spec, 'created', (spec.lot ?? AUDIT_LOT).session, spec.createdAgo, 'draft')
}

/** Une mission par statut de la file (maquette 31), et la mission terminée de la maquette 38. */
const AUDIT_MISSIONS: readonly Omit<MissionFixture, 'dependsOn'>[] = [
  {
    mission: { ...core(LCP, VALIDATED_AGO), ...OPEN, status: 'ready', validation: VALIDATION },
    events: [created(LCP), event(LCP, 'validated', BRICE, VALIDATED_AGO)],
  },
  {
    mission: {
      ...core(FONTS, MINUTE),
      ...OPEN,
      status: 'in_progress',
      validation: VALIDATION,
      claim: { session: WEB_2, acquiredAt: ago(18 * MINUTE), expiresAt: ago(MINUTE - 30 * MINUTE) },
    },
    events: [
      created(FONTS),
      event(FONTS, 'validated', BRICE, VALIDATED_AGO),
      event(FONTS, 'taken', WEB_2, 18 * MINUTE),
      event(FONTS, 'freshness', WEB_2, 17 * MINUTE, MISSION_EVENT_DETAILS.freshness(0)),
    ],
  },
  {
    mission: { ...core(VENDOR, 2 * HOUR), ...OPEN, status: 'ready', validation: VALIDATION },
    events: [
      created(VENDOR),
      event(VENDOR, 'validated', BRICE, VALIDATED_AGO),
      event(VENDOR, 'taken', WEB_2, 2 * HOUR + 5 * MINUTE),
      event(VENDOR, 'freshness', WEB_2, 2 * HOUR, MISSION_EVENT_DETAILS.freshness(2)),
      event(VENDOR, 'released', WEB_2, 2 * HOUR - MINUTE),
    ],
  },
  {
    mission: { ...core(FOOTER, FOOTER.createdAgo), ...OPEN, status: 'draft', validation: null },
    events: [created(FOOTER)],
  },
  {
    mission: {
      ...core(IMAGES, 3 * HOUR),
      status: 'done',
      validation: VALIDATION,
      claim: null,
      result: {
        summary:
          'Visuels servis en AVIF par @nuxt/image, avec des srcset adaptés au viewport. Poids des images de la home divisé par 4.',
        deliverables: [{ kind: 'pr', ref: '!4812' }],
        metrics: [
          { name: 'Poids des images', before: '1,9 Mo', after: '0,46 Mo' },
          { name: 'LCP mobile', before: '3,8 s', after: '3,4 s' },
        ],
        acceptanceMet: true,
      },
      dropReason: null,
      closedAt: ago(3 * HOUR),
    },
    events: [
      created(IMAGES),
      event(IMAGES, 'validated', BRICE, VALIDATED_AGO),
      event(IMAGES, 'taken', WEB_2, 5 * HOUR),
      event(IMAGES, 'freshness', WEB_2, 5 * HOUR - MINUTE, MISSION_EVENT_DETAILS.freshness(0)),
      event(IMAGES, 'completed', WEB_2, 3 * HOUR),
    ],
  },
  {
    mission: {
      ...core(PREFETCH, 4 * HOUR),
      status: 'dropped',
      validation: VALIDATION,
      claim: null,
      result: null,
      dropReason: 'Doublon : le prefetch du menu est déjà désactivé par la PR !4790.',
      closedAt: ago(4 * HOUR),
    },
    events: [
      created(PREFETCH),
      event(PREFETCH, 'validated', BRICE, VALIDATED_AGO),
      event(
        PREFETCH,
        'dropped',
        BRICE,
        4 * HOUR,
        'Doublon : le prefetch du menu est déjà désactivé par la PR !4790.',
      ),
    ],
  },
]

// ── Lot à dépendances (orchestration multi-plateformes) ───────────────────────

export const AUTH_BATCH_ID = 'auth-sessions-2026-11'
const AUTH_COMMIT = 'c7d2f10'
const API_1 = session('brice', 'api-1', API)

const AUTH_LOT: Lot = {
  label: 'Migration auth · sessions Nitro',
  batchId: AUTH_BATCH_ID,
  session: session('brice', 'auth-1'),
  commit: AUTH_COMMIT,
  workspaceId: MIGRATION_AUTH_ID,
}
/** Création du lot : il y a 3 h ; validé 10 min plus tard. */
const AUTH_AT = 3 * HOUR
const AUTH_VALIDATED_AGO = AUTH_AT - 10 * MINUTE
const AUTH_VALIDATION = { by: 'brice', at: ago(AUTH_VALIDATED_AGO) }
/** Fin du contrat : le web est débloqué dans la même transaction. */
const CONTRACT_DONE_AGO = 90 * MINUTE
const API_TAKEN_AGO = 80 * MINUTE

function authPrompt(goal: string, files: readonly string[], todo: string): string {
  return templatePrompt(
    goal,
    `Workspace migration-auth, commit \`${AUTH_COMMIT}\`. Le JWT est stocké en localStorage ; la session httpOnly gérée par Nitro le remplace (cookie av_session).`,
    files,
    todo,
    'Parcours de connexion vert sur la plateforme, sans régression de POST /auth/token.',
  )
}

function authSpec(
  slug: string,
  title: string,
  summary: string,
  repo: string,
  files: readonly string[],
  todo: string,
  createdAgo: number,
): Spec {
  return {
    id: `mission-${slug}`,
    slug,
    title,
    summary,
    prompt: authPrompt(summary, files, todo),
    priority: 'P1',
    tags: ['auth', repo.slice(repo.indexOf('/') + 1)],
    files,
    createdAgo,
    lot: AUTH_LOT,
    repo,
  }
}

const CONTRACT = authSpec(
  'auth-contrat-session',
  'Publier le contrat de POST /auth/session',
  'Contrat OpenAPI de la session httpOnly, avant les implémentations',
  API,
  ['openapi/auth.yaml'],
  'Décrire POST /auth/session, le cookie av_session et la fin de POST /auth/token.',
  AUTH_AT,
)
const ENDPOINT = authSpec(
  'auth-endpoint-session',
  'Implémenter POST /auth/session',
  'Endpoint Nitro qui pose le cookie de session av_session',
  API,
  ['server/api/auth/session.post.ts'],
  'Implémenter l’endpoint selon le contrat publié.',
  AUTH_AT - MINUTE,
)
const WEB = authSpec(
  'auth-session-web',
  'Brancher le front sur la session Nitro',
  'Le front lit la session par cookie au lieu du JWT en localStorage',
  FRONT,
  ['apps/web/src/auth/useSession.ts'],
  'Remplacer la lecture du JWT par la session, selon le contrat publié.',
  AUTH_AT - 2 * MINUTE,
)
const IOS_APP = authSpec(
  'auth-session-ios',
  'Passer l’app iOS au cookie de session',
  'L’app iOS garde le cookie av_session au lieu du JWT',
  IOS,
  ['App/Auth/SessionStore.swift'],
  'Stocker le cookie de session et le renvoyer, une fois l’endpoint déployé.',
  AUTH_AT - 3 * MINUTE,
)

function validated(spec: Spec): MissionEvent {
  return event(spec, 'validated', BRICE, AUTH_VALIDATED_AGO)
}

const AUTH_MISSIONS: readonly MissionFixture[] = [
  {
    mission: {
      ...core(CONTRACT, CONTRACT_DONE_AGO),
      status: 'done',
      validation: AUTH_VALIDATION,
      claim: null,
      result: {
        summary:
          'Contrat publié : POST /auth/session pose le cookie av_session ; POST /auth/token reste disponible jusqu’à la fin de la migration.',
        deliverables: [{ kind: 'pr', ref: '!1290' }],
        metrics: [],
        acceptanceMet: true,
      },
      dropReason: null,
      closedAt: ago(CONTRACT_DONE_AGO),
    },
    events: [
      created(CONTRACT),
      validated(CONTRACT),
      event(CONTRACT, 'taken', API_1, AUTH_VALIDATED_AGO - 5 * MINUTE),
      event(CONTRACT, 'completed', API_1, CONTRACT_DONE_AGO),
    ],
    dependsOn: [],
  },
  {
    mission: {
      ...core(ENDPOINT, API_TAKEN_AGO),
      ...OPEN,
      status: 'in_progress',
      validation: AUTH_VALIDATION,
      claim: { session: API_1, acquiredAt: ago(API_TAKEN_AGO), expiresAt: ago(-25 * MINUTE) },
    },
    events: [
      created(ENDPOINT),
      validated(ENDPOINT),
      event(
        ENDPOINT,
        'unblocked',
        { system: 'job' },
        CONTRACT_DONE_AGO,
        MISSION_EVENT_DETAILS.unblocked,
      ),
      event(ENDPOINT, 'taken', API_1, API_TAKEN_AGO),
    ],
    dependsOn: [CONTRACT.slug],
  },
  {
    mission: {
      ...core(WEB, CONTRACT_DONE_AGO),
      ...OPEN,
      status: 'ready',
      validation: AUTH_VALIDATION,
      // Déblocage : l'échéance repart de la fin du contrat (`unblock` du domaine).
      expiresAt: ago(CONTRACT_DONE_AGO - MISSION_EXPIRY_MS),
    },
    events: [
      created(WEB),
      validated(WEB),
      event(
        WEB,
        'unblocked',
        { system: 'job' },
        CONTRACT_DONE_AGO,
        MISSION_EVENT_DETAILS.unblocked,
      ),
    ],
    dependsOn: [CONTRACT.slug],
  },
  {
    mission: {
      ...core(IOS_APP, AUTH_VALIDATED_AGO),
      ...OPEN,
      status: 'ready',
      validation: AUTH_VALIDATION,
    },
    events: [created(IOS_APP), validated(IOS_APP)],
    dependsOn: [CONTRACT.slug, ENDPOINT.slug],
  },
]

// ── Lot « Perf déconnecté » (refonte UX, maquettes 01 à 03) ─────────────────────

export const OFFLINE_BATCH_ID = 'perf-deconnecte-2026-11'
const OFFLINE_COMMIT = '0c40735'
const ILOKYOU = 'allovoisins/ilokyou'
const OFFLINE_LOT: Lot = {
  label: 'Perf déconnecté',
  batchId: OFFLINE_BATCH_ID,
  session: session('brice', 'perf-1', ILOKYOU),
  commit: OFFLINE_COMMIT,
  workspaceId: null,
}
/** Créé il y a 11 j 10 min : les 10 missions expirent sous 72 h (pastille d’urgence de l’accueil). */
const OFFLINE_AT = 11 * 24 * HOUR + 10 * MINUTE

/** Titre, constat, fichier principal : 4 P1 puis 6 P2, dans l'ordre des maquettes. */
const OFFLINE_ITEMS: readonly (readonly [MissionCore['priority'], string, string, string])[] = [
  [
    'P1',
    'Mesurer la ligne de base perf de /v/, /r/ et de la home déconnectée',
    'Lighthouse mobile en médianes (5 runs) sur trois pages déconnectées legacy.',
    'docs/perf/baseline.md',
  ],
  [
    'P1',
    'Rendre cachables (HTTP et bfcache) les pages déconnectées anonymes',
    'Le layout déconnecté force Cache-Control no-store sur toutes les pages : pas de cache HTTP ni de bfcache.',
    'src/Layout/OfflineLayout.php',
  ],
  [
    'P1',
    'Retirer le délai volontaire du splash de la home déconnectée (is_loading)',
    'La home déconnectée garde un splash is_loading pendant 800 ms avant le premier rendu utile.',
    'web/js/home/splash.js',
  ],
  [
    'P1',
    'Charger à la demande les modales SeoFilters, SeoSubMenu et SeoSearch',
    'Les trois modales SEO sont montées au chargement alors qu’aucune n’est visible.',
    'web/js/seo/modals.js',
  ],
  [
    'P2',
    'Différer Google One Tap sur la home et /r/ comme c’est déjà fait sur /v/',
    'Google One Tap est chargé dès le rendu sur la home et /r/, pas sur /v/.',
    'templates/partials/google_one_tap.html.twig',
  ],
  [
    'P2',
    'Charger seo_vue_modal_container.js à la première interaction',
    'seo_vue_modal_container.js (96 ko) est chargé en synchrone sur toutes les pages déconnectées.',
    'templates/layout/offline.html.twig',
  ],
  [
    'P2',
    'Servir les avatars de /r/ à la bonne taille, avec dimensions et chargement différé',
    'Les avatars de /r/ sont servis en 400 px pour un affichage en 48 px, sans width ni height.',
    'templates/r/avatar.html.twig',
  ],
  [
    'P2',
    'Faire utiliser le sprite d’icônes déconnecté par sqlcon sur les pages déconnectées',
    'sqlcon charge le sprite d’icônes complet (connecté) au lieu du sprite déconnecté.',
    'web/js/sqlcon/icons.js',
  ],
  [
    'P2',
    'Précharger la police principale des pages déconnectées',
    'La police principale est découverte tardivement par le CSS sur les pages déconnectées.',
    'templates/layout/offline.html.twig',
  ],
  [
    'P2',
    'Supprimer le polyfill IntersectionObserver des pages déconnectées',
    'Un polyfill IntersectionObserver de 7 ko est encore servi à tous les navigateurs.',
    'web/js/polyfills.js',
  ],
]

const OFFLINE_MISSIONS: readonly MissionFixture[] = OFFLINE_ITEMS.map(
  ([priority, title, finding, file], index) => {
    const spec: Spec = {
      id: `mission-offline-${index + 1}`,
      slug: `perf-deconnecte-${index + 1}`,
      title,
      summary: finding,
      prompt: templatePrompt(
        title,
        `Audit des pages déconnectées, commit \`${OFFLINE_COMMIT}\`. ${finding}`,
        [file],
        'Appliquer le correctif, puis mesurer avant et après.',
        'Gain mesuré sur 5 passages Lighthouse mobile (médiane), sans régression visuelle.',
      ),
      priority,
      tags: ['ilokyou', 'performance'],
      files: [file],
      // Une minute d'écart : l'ordre de création suit celui des maquettes.
      createdAgo: OFFLINE_AT - index * MINUTE,
      lot: OFFLINE_LOT,
      repo: ILOKYOU,
    }
    return {
      mission: { ...core(spec, spec.createdAgo), ...OPEN, status: 'draft', validation: null },
      events: [created(spec)],
      dependsOn: [],
    }
  },
)

export const MISSION_FIXTURES: readonly MissionFixture[] = [
  ...OFFLINE_MISSIONS,
  ...AUDIT_MISSIONS.map((fixture) => ({ ...fixture, dependsOn: [] })),
  ...AUTH_MISSIONS,
]

/** Prérequis d'une mission des fixtures (slug, titre, statut), dans l'ordre déclaré. */
export function fixturePrerequisites(slug: string): MissionPrerequisite[] {
  const fixture = MISSION_FIXTURES.find(({ mission }) => mission.slug === slug)
  return (fixture?.dependsOn ?? []).flatMap((prerequisite) => {
    const found = MISSION_FIXTURES.find(({ mission }) => mission.slug === prerequisite)?.mission
    return found === undefined
      ? []
      : [{ slug: found.slug, title: found.title, status: found.status }]
  })
}
