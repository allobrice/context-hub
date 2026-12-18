import { useId, useState } from 'react'
import { Link } from 'react-router'

import { toContextId } from '@mnemo/domain/context/types.ts'
import { joinCommand, type Claim, type WorkspaceDetail } from '@mnemo/domain/workspaces/types.ts'
import { paths } from '../../app/paths.ts'
import { useServices } from '../../app/providers/servicesContext.ts'
import { Button } from '../../components/Button/Button.tsx'
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.tsx'
import { CopyField } from '../../components/CopyField/CopyField.tsx'
import { Icon } from '../../components/Icon/Icon.tsx'
import { Tag } from '../../components/Tag/Tag.tsx'
import { cx } from '../../lib/cx.ts'
import { failureOf } from '../../lib/errors.ts'
import { Field, TextInput } from '../../components/Field/Field.tsx'
import { fieldHintId } from '../../components/Field/fieldIds.ts'
import {
  useForceRelease,
  useSendTestNotification,
  useUpdateWorkspaceSettings,
} from './useWorkspaces.ts'
import { formatRelativeDate } from '../../lib/format.ts'
import { Tooltip } from '../../components/Tooltip/Tooltip.tsx'
import {
  activeSessionsLabel,
  CLAIM_WARNING_MINUTES,
  formatElapsed,
  minutesLeft,
  participantActivity,
  TEAMS_WEBHOOK_HINT,
} from './workspacePresentation.ts'
import styles from './Workspace.module.scss'

/** Colonne de droite : rejoindre, participants, zones réservées, contextes liés (maquette 26). */
export function WorkspaceAside({ detail }: { detail: WorkspaceDetail }) {
  const open = detail.workspace.status === 'open'
  return (
    <aside className={styles.aside} aria-label="Sessions et zones réservées">
      {open && <JoinPanel slug={detail.workspace.slug} />}
      <ParticipantsPanel detail={detail} />
      <ClaimsPanel detail={detail} />
      {detail.linkedContexts.length > 0 && <LinkedContextsPanel detail={detail} />}
      {open && <NotificationsPanel detail={detail} />}
    </aside>
  )
}

function JoinPanel({ slug }: { slug: string }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={cx(styles.panel, styles.joinPanel)}>
      <div className={styles.panelTitleLine}>
        <Icon name="terminal" />
        <h2 id={headingId} className={styles.sectionTitle}>
          Rejoindre depuis Claude Code
        </h2>
        <HelpTip
          label="À propos de la commande"
          text="Nécessite le plugin mnemo. Il injecte le résumé du workspace au démarrage de la session, puis les nouvelles entrées à chaque prompt, et bloque l’écriture dans une zone réservée par une autre session."
        />
      </div>
      <CopyField value={joinCommand(slug)} copyLabel="Copier la commande" />
      <Link to={paths.mcp} className={styles.pluginLink}>
        Installer le plugin mnemo
      </Link>
    </section>
  )
}

/** Sessions en puces (SPEC-UX §3) : la puce d'une session active est marquée d'un point vert. */
function ParticipantsPanel({ detail }: { detail: WorkspaceDetail }) {
  const { clock } = useServices()
  const now = clock.now()
  const open = detail.workspace.status === 'open'
  const participants = detail.participants
  const active = participants.filter((participant) => participant.active).length
  const lastSeen = participants.reduce<string | null>(
    (latest, { lastSeenAt }) => (latest === null || lastSeenAt > latest ? lastSeenAt : latest),
    null,
  )
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Sessions
        </h2>
        <span className={styles.panelCount}>
          {open ? activeSessionsLabel(active, participants.length) : participants.length}
        </span>
      </div>
      {participants.length === 0 ? (
        <p className={styles.panelEmpty}>Aucune session n’a encore rejoint ce workspace.</p>
      ) : (
        <div className={styles.sessionsBody}>
          <ul className={styles.sessionChips}>
            {participants.map(({ session, active: isActive, lastSeenAt }) => {
              const live = open && isActive
              const activity = open ? participantActivity(lastSeenAt, isActive, now) : 'déconnecté'
              const owner =
                session.repo === null ? session.userName : `${session.userName} · ${session.repo}`
              return (
                <li
                  key={`${session.userId}:${session.sessionLabel}`}
                  className={cx(styles.sessionChip, live && styles.sessionChipActive)}
                  title={`${owner} · ${activity}`}
                >
                  {live && <span className={cx(styles.dot, styles.dotOk)} aria-hidden="true" />}
                  {session.sessionLabel}
                  <span className={styles.visuallyHidden}>
                    {' '}
                    ({owner}, {activity})
                  </span>
                </li>
              )
            })}
          </ul>
          {open && lastSeen !== null && (
            <p className={styles.small}>
              {active === 0
                ? `Toutes inactives depuis ${withPeriod(formatRelativeDate(lastSeen, now))}`
                : `Dernière activité ${withPeriod(formatElapsed(lastSeen, now))}`}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

function ClaimsPanel({ detail }: { detail: WorkspaceDetail }) {
  const { clock } = useServices()
  const now = clock.now()
  const open = detail.workspace.status === 'open'
  const release = useForceRelease(detail.workspace.slug)
  const [releasing, setReleasing] = useState<Claim | null>(null)
  const headingId = useId()
  // Le plus récemment réservé d'abord (maquette 26).
  const claims = [...detail.claims].sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt))

  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Zones réservées
        </h2>
        {open && (
          <HelpTip
            label="À propos des zones réservées"
            text="Une session réserve une zone (claim) pour y écrire seule. Un claim expire sans activité de sa session ; le libérer de force prévient la session qui le détient."
          />
        )}
        <span className={styles.panelCount}>{claims.length > 0 ? claims.length : null}</span>
      </div>
      {claims.length === 0 ? (
        <p className={styles.panelEmpty}>Aucune.</p>
      ) : (
        <ul className={styles.list}>
          {claims.map((claim) => {
            const left = minutesLeft(claim, now)
            return (
              <li key={claim.id} className={styles.claim}>
                <div className={styles.claimLine}>
                  <code className={styles.claimArea}>{claim.area}</code>
                  {open && (
                    <Button
                      size="sm"
                      aria-label={`Libérer de force le claim ${claim.area}`}
                      onClick={() => {
                        setReleasing(claim)
                      }}
                    >
                      Libérer
                    </Button>
                  )}
                </div>
                <div className={styles.claimMeta}>
                  <Tag name={claim.repo} />
                  <span>
                    par <span className={styles.holder}>{claim.holder.sessionLabel}</span>
                  </span>
                  <span
                    className={cx(styles.expiry, left < CLAIM_WARNING_MINUTES && styles.expirySoon)}
                  >
                    expire dans {left} min
                  </span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <ConfirmDialog
        open={releasing !== null}
        title="Libérer de force ce claim ?"
        confirmLabel="Libérer"
        tone="danger"
        pending={release.isPending}
        error={failureOf(release.error)}
        onConfirm={() => {
          if (!releasing) return
          release.mutate(releasing.id, {
            onSuccess: () => {
              setReleasing(null)
            },
          })
        }}
        onCancel={() => {
          release.reset()
          setReleasing(null)
        }}
      >
        {releasing && (
          <>
            La zone <code className={styles.mono}>{releasing.area}</code> ({releasing.repo}) est
            réservée par la session{' '}
            <span className={styles.mono}>{releasing.holder.sessionLabel}</span> (
            {releasing.holder.userName}). Une entrée système la préviendra ; d’autres sessions
            pourront alors écrire dans cette zone.
          </>
        )}
      </ConfirmDialog>
    </section>
  )
}

function LinkedContextsPanel({ detail }: { detail: WorkspaceDetail }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={cx(styles.panel, styles.linkedPanel)}>
      <h2 id={headingId} className={styles.sectionTitle}>
        Contextes liés
      </h2>
      {detail.linkedContexts.map((context) => (
        <Link
          key={context.id}
          to={paths.context(toContextId(context.id))}
          className={styles.linked}
        >
          {context.title} <span className={styles.version}>v{context.version}</span>
        </Link>
      ))}
      <span className={styles.note}>
        Ces contextes publiés sont inclus dans le résumé injecté aux sessions.
      </span>
    </section>
  )
}

/**
 * Notification Teams des questions : l'URL du webhook est un secret, saisie en `password` et jamais
 * relue (le serveur ne sert que `notifyWebhookConfigured`).
 */
function NotificationsPanel({ detail }: { detail: WorkspaceDetail }) {
  const slug = detail.workspace.slug
  const update = useUpdateWorkspaceSettings(slug)
  const sendTest = useSendTestNotification(slug)
  const [webhook, setWebhook] = useState('')
  const [removing, setRemoving] = useState(false)
  const headingId = useId()
  const inputId = useId()
  const configured = detail.notifyWebhookConfigured
  const error = failureOf(update.error) ?? failureOf(sendTest.error)

  return (
    <section aria-labelledby={headingId} className={cx(styles.panel, styles.notifyPanel)}>
      <div className={styles.panelTitleLine}>
        <h2 id={headingId} className={styles.sectionTitle}>
          Notifications
        </h2>
        <HelpTip
          label="À propos des notifications Teams"
          text="Chaque question publiée dans ce workspace, par une session ou depuis l’UI, est envoyée dans le canal Teams du webhook. La carte affiche un extrait et un lien vers la question."
        />
      </div>
      {configured ? (
        <>
          <p className={styles.notifyStatus}>
            <span className={cx(styles.dot, styles.dotOk)} aria-hidden="true" />
            Teams : configuré
          </p>
          <div className={styles.notifyActions}>
            <Button
              size="sm"
              disabled={sendTest.isPending}
              onClick={() => {
                update.reset()
                sendTest.mutate()
              }}
            >
              {sendTest.isPending ? 'Envoi…' : 'Envoyer un test'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                sendTest.reset()
                setRemoving(true)
              }}
            >
              Retirer
            </Button>
          </div>
        </>
      ) : (
        <form
          className={styles.notifyForm}
          onSubmit={(event) => {
            event.preventDefault()
            sendTest.reset()
            update.mutate(
              { notifyWebhook: webhook.trim() },
              {
                onSuccess: () => {
                  setWebhook('')
                },
              },
            )
          }}
        >
          <Field label="Webhook Teams" htmlFor={inputId} hint={TEAMS_WEBHOOK_HINT}>
            <TextInput
              id={inputId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={fieldHintId(inputId)}
              value={webhook}
              onChange={(event) => {
                setWebhook(event.target.value)
              }}
            />
          </Field>
          <Button type="submit" size="sm" disabled={webhook.trim() === '' || update.isPending}>
            Enregistrer
          </Button>
        </form>
      )}
      <div role="status" className={styles.small}>
        {sendTest.data?.delivered === true && 'Message de test envoyé dans le canal.'}
        {sendTest.data?.delivered === false &&
          'Teams n’a pas accepté le message : vérifiez le webhook dans Power Automate.'}
      </div>
      {error !== null && !removing && (
        <p role="alert" className={styles.inlineError}>
          {error}
        </p>
      )}
      <ConfirmDialog
        open={removing}
        title="Retirer le webhook Teams ?"
        confirmLabel="Retirer"
        tone="danger"
        pending={update.isPending}
        error={failureOf(update.error)}
        onConfirm={() => {
          update.mutate(
            { notifyWebhook: null },
            {
              onSuccess: () => {
                setRemoving(false)
              },
            },
          )
        }}
        onCancel={() => {
          update.reset()
          setRemoving(false)
        }}
      >
        Les questions de ce workspace ne seront plus envoyées dans Teams. Pour les réactiver, il
        faudra coller de nouveau l’URL du webhook.
      </ConfirmDialog>
    </section>
  )
}

/** Explication longue en info-bulle (SPEC-UX §3) : au survol et au focus, Échap la masque. */
function HelpTip({ label, text }: { label: string; text: string }) {
  return (
    <Tooltip content={text}>
      {(trigger) => (
        <button type="button" aria-label={label} className={styles.helpTip} {...trigger}>
          ?
        </button>
      )}
    </Tooltip>
  )
}

/** Point final, sans doubler celui d'une date abrégée (« 17 nov. »). */
function withPeriod(text: string): string {
  return text.endsWith('.') ? text : `${text}.`
}
