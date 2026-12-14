import { useQueryClient } from '@tanstack/react-query'
import { Link, NavLink, useLocation, useNavigate } from 'react-router'

import { isCollectionListed } from '@mnemo/domain/taxonomy/collections.ts'
import type { ScopeKind } from '@mnemo/domain/context/types.ts'
import { SCOPE_KINDS } from '@mnemo/domain/context/types.ts'
import { BrandMark } from '../../components/BrandMark/BrandMark.tsx'
import { IconButton } from '../../components/IconButton/IconButton.tsx'
import { Icon } from '../../components/Icon/Icon.tsx'
import { UserAvatar } from '../../components/UserAvatar/UserAvatar.tsx'
import type { IconName } from '../../components/Icon/icons.ts'
import { cx } from '../../lib/cx.ts'
import { SCOPE_LABELS } from '../../lib/labels.ts'
import { paths } from '../paths.ts'
import { useServices } from '../providers/servicesContext.ts'
import { useWorkspaceOverview } from '../queries.ts'
import { useTheme } from '../theme/themeContext.ts'
import {
  FOCUS_SEARCH_STATE,
  LIBRARY_SEARCH_SELECTOR,
  libraryHref,
} from '../../features/library/libraryParams.ts'
import type { InboxCounts } from '../../../application/ports/OverviewRepository.ts'
import { modifierHotkeyLabel, useModifierHotkey } from '../../hooks/useHotkey.ts'
import styles from './Sidebar.module.scss'

/** Chaîne garantie : NavLink n'accepte pas `undefined` avec exactOptionalPropertyTypes. */
const linkClassName = cx(styles.link)

const SCOPE_ICONS: Readonly<Record<ScopeKind, IconName>> = {
  personal: 'user',
  project: 'branch',
  team: 'users',
}

/** Navigation principale (SPEC §4). Collections et portées : uniquement sur la Bibliothèque (décision phase 0). */
export function Sidebar() {
  const { data: overview } = useWorkspaceOverview()
  const { theme, toggleTheme } = useTheme()
  const { pathname } = useLocation()
  const { session } = useServices()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  /** Ferme la session puis vide le cache : aucune donnée de l'utilisateur ne reste en mémoire. */
  const logout = () => {
    void session
      .logout()
      .catch(() => undefined)
      .finally(() => {
        queryClient.clear()
        void navigate(paths.login(), { replace: true })
      })
  }
  const onLibrary = pathname === paths.library
  /** La Bibliothèque reste l'entrée active sur le Détail et l'Éditeur d'un contexte (maquettes 08, 12). */
  const inLibrary = onLibrary || pathname.startsWith('/contexts/')
  const collections = overview?.collections.filter(isCollectionListed)

  return (
    <nav aria-label="Navigation principale" className={styles.sidebar}>
      <Link to={paths.inbox} className={styles.brand}>
        <BrandMark size={28} className={styles.logo} />
        <span className={styles.brandText}>
          <span className={styles.brandName}>Mnémosyne</span>
          <span className={styles.brandSub}>{overview?.workspaceName ?? ' '}</span>
        </span>
      </Link>

      <SearchButton onLibrary={onLibrary} />

      <div className={styles.group}>
        <NavLink to={paths.inbox} end className={linkClassName}>
          <Icon name="home" />
          <span className={styles.label}>À traiter</span>
          {overview && (
            <span className={styles.count} title="Missions à valider, questions et brouillons">
              {inboxTotal(overview.inbox)}
              <span className="visually-hidden"> en attente de décision</span>
            </span>
          )}
        </NavLink>
        <NavLink to={paths.missions()} className={linkClassName}>
          <Icon name="mission" />
          <span className={styles.label}>Missions</span>
          {overview && (
            <span className={styles.count} title="Missions actives : à valider, prêtes ou en cours">
              {overview.missionTodoCount}
              <span className="visually-hidden"> missions actives</span>
            </span>
          )}
        </NavLink>
        <NavLink to={paths.workspaces()} className={linkClassName}>
          <Icon name="workspace" />
          <span className={styles.label}>Workspaces</span>
          {overview && (
            <span className={styles.count}>
              {overview.openWorkspaceCount}
              <span className="visually-hidden"> ouverts</span>
            </span>
          )}
        </NavLink>
        <Link
          to={paths.library}
          className={linkClassName}
          aria-current={inLibrary ? 'page' : undefined}
        >
          <Icon name="book" />
          <span className={styles.label}>Bibliothèque</span>
          {overview && <span className={styles.count}>{overview.contextCount}</span>}
        </Link>
        <NavLink to="/taxonomy" className={linkClassName}>
          <Icon name="tag" />
          <span className={styles.label}>Tags &amp; collections</span>
        </NavLink>
        <NavLink to="/mcp" className={linkClassName}>
          <Icon name="plug" />
          <span className={styles.label}>Connexion MCP</span>
        </NavLink>
      </div>

      {onLibrary && overview && (
        <>
          <div className={styles.group} role="group" aria-labelledby="sidebar-collections">
            <span id="sidebar-collections" className={styles.groupTitle}>
              Collections
            </span>
            {collections?.map((collection) => (
              <Link
                key={collection.id}
                to={libraryHref({ collectionId: collection.id })}
                className={linkClassName}
              >
                <Icon name="folder" size={14} />
                <span className={styles.label}>{collection.name}</span>
                <span className={styles.count}>{collection.contextCount}</span>
              </Link>
            ))}
          </div>
          <div className={styles.group} role="group" aria-labelledby="sidebar-scopes">
            <span id="sidebar-scopes" className={styles.groupTitle}>
              Portée
            </span>
            {SCOPE_KINDS.map((kind) => (
              <Link key={kind} to={libraryHref({ scope: kind })} className={linkClassName}>
                <Icon name={SCOPE_ICONS[kind]} size={14} />
                <span className={styles.label}>{SCOPE_LABELS[kind]}</span>
                <span className={styles.count}>{overview.scopeCounts[kind]}</span>
              </Link>
            ))}
          </div>
        </>
      )}

      <div className={styles.footer}>
        {overview && (
          <div className={styles.server}>
            <span
              className={cx(
                styles.dot,
                overview.mcpServer.status === 'online' ? styles.online : styles.offline,
              )}
              aria-hidden="true"
            />
            <span>
              {overview.mcpServer.status === 'online'
                ? 'Serveur MCP en ligne'
                : 'Serveur MCP hors ligne'}
            </span>
            <span className={styles.transport}>{overview.mcpServer.transport}</span>
          </div>
        )}
        <div className={styles.user}>
          {overview ? (
            <UserAvatar
              name={overview.currentUser.name}
              avatarUrl={overview.currentUser.avatarUrl}
            />
          ) : (
            <span className={styles.avatarPlaceholder} aria-hidden="true" />
          )}
          <span className={styles.userName}>{overview?.currentUser.name}</span>
          <IconButton
            icon="moon"
            label="Basculer le thème clair / sombre"
            title={theme === 'dark' ? 'Passer au thème clair' : 'Passer au thème sombre'}
            aria-pressed={theme === 'dark'}
            onClick={toggleTheme}
          />
          <IconButton
            icon="log-out"
            label="Se déconnecter"
            title="Se déconnecter"
            onClick={logout}
          />
        </div>
      </div>
    </nav>
  )
}

/** Compteur « À traiter » : missions à valider, questions ouvertes et brouillons (SPEC-UX §1). */
function inboxTotal(inbox: InboxCounts): number {
  return inbox.toValidate + inbox.openQuestions + inbox.myDrafts
}

/**
 * « Rechercher » (⌘K / Ctrl K, partout). La seule recherche est celle des contextes : hors de la
 * Bibliothèque, on y va et son champ prend le focus (SPEC-UX §1 : pas encore de recherche globale).
 */
function SearchButton({ onLibrary }: { onLibrary: boolean }) {
  const navigate = useNavigate()
  const search = () => {
    const field = onLibrary
      ? document.querySelector<HTMLInputElement>(LIBRARY_SEARCH_SELECTOR)
      : null
    if (field !== null) {
      field.focus()
      field.select()
      return
    }
    void navigate(paths.library, { state: FOCUS_SEARCH_STATE })
  }
  useModifierHotkey('k', search)
  return (
    <button
      type="button"
      className={styles.search}
      aria-keyshortcuts="Meta+K Control+K"
      onClick={search}
    >
      <Icon name="search" size={14} />
      <span className={styles.searchLabel}>Rechercher</span>
      <kbd className={styles.kbd} aria-hidden="true">
        {modifierHotkeyLabel('k')}
      </kbd>
    </button>
  )
}
