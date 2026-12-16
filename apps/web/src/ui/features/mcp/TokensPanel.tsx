import { useId, useState, type SubmitEvent } from 'react'

import {
  API_TOKEN_LABEL_MAX_LENGTH,
  API_TOKEN_LIFETIMES,
  DEFAULT_API_TOKEN_LIFETIME,
  type ApiTokenLifetime,
  type ApiTokenStatus,
} from '@mnemo/domain/tokens/apiTokens.ts'
import type { AgentToken } from '../../../application/ports/TokenRepository.ts'
import { Badge, type BadgeTone } from '../../components/Badge/Badge.tsx'
import { Button } from '../../components/Button/Button.tsx'
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.tsx'
import { CopyField } from '../../components/CopyField/CopyField.tsx'
import { Field, Select, TextInput } from '../../components/Field/Field.tsx'
import { LoadErrorState } from '../../components/LoadErrorState/LoadErrorState.tsx'
import { Skeleton } from '../../components/Skeleton/Skeleton.tsx'
import { failureMessage } from '../../lib/errors.ts'
import { formatDate, formatShortDateTime } from '../../lib/format.ts'
import styles from './TokensPanel.module.scss'
import { useIssueToken, useRevokeToken, useTokens } from './useTokens.ts'

const LIFETIME_LABELS: Readonly<Record<string, string>> = {
  '30': '30 jours',
  '90': '90 jours',
  '365': '1 an',
  never: 'Sans expiration',
}

const lifetimeKey = (lifetime: ApiTokenLifetime) => (lifetime === null ? 'never' : String(lifetime))

function parseLifetime(key: string): ApiTokenLifetime {
  return API_TOKEN_LIFETIMES.find((lifetime) => lifetimeKey(lifetime) === key) ?? null
}

const STATUS: Readonly<Record<ApiTokenStatus, { label: string; tone: BadgeTone }>> = {
  active: { label: 'Actif', tone: 'ok' },
  expired: { label: 'Expiré', tone: 'warn' },
  revoked: { label: 'Révoqué', tone: 'neutral' },
}

/**
 * Jetons d'agent de l'utilisateur : émission (affichée une seule fois), liste, révocation. Un jeton
 * sert à une session Claude Code (`MNEMO_TOKEN`) ; jamais à l'UI, qui a sa session.
 */
export function TokensPanel({ headingLevel = 2 }: { headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  const tokens = useTokens()
  const issue = useIssueToken()
  const revoke = useRevokeToken()
  const [revoking, setRevoking] = useState<AgentToken | null>(null)
  const labelId = useId()
  const lifetimeId = useId()

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const label = form.get('label')
    const lifetime = form.get('lifetime')
    if (typeof label !== 'string' || label.trim() === '' || typeof lifetime !== 'string') return
    issue.mutate({ label: label.trim(), lifetimeDays: parseLifetime(lifetime) })
  }

  const issued = issue.data
  return (
    <section className={styles.panel} aria-labelledby="tokens-title">
      <Heading id="tokens-title" className={styles.title}>
        Mes jetons d’agent
      </Heading>
      <p className={styles.lead}>
        Un jeton par poste ou par usage : il donne à Claude Code l’accès à vos contextes et
        missions, sans les actions réservées à l’UI (valider, publier). Révoquez-le dès qu’il ne
        sert plus.
      </p>

      {issued ? (
        <div className={styles.issued} role="status" aria-label="Jeton créé">
          <p className={styles.issuedTitle}>
            Jeton « {issued.apiToken.label} » créé. Copiez-le maintenant : il ne sera plus affiché.
          </p>
          <CopyField value={issued.token} copyLabel="Copier le jeton" />
          <p className={styles.hint}>
            Puis, dans votre shell : <span className={styles.mono}>export MNEMO_TOKEN=…</span>{' '}
            (jamais dans un fichier versionné).
          </p>
          <Button
            size="sm"
            onClick={() => {
              issue.reset()
            }}
          >
            J’ai copié le jeton
          </Button>
        </div>
      ) : (
        <form className={styles.form} onSubmit={submit}>
          <Field label="Nom du jeton" htmlFor={labelId} hint="Ex. « Portable », « Poste fixe ».">
            <TextInput
              id={labelId}
              name="label"
              required
              maxLength={API_TOKEN_LABEL_MAX_LENGTH}
              autoComplete="off"
            />
          </Field>
          <Field label="Validité" htmlFor={lifetimeId}>
            <Select
              id={lifetimeId}
              name="lifetime"
              defaultValue={lifetimeKey(DEFAULT_API_TOKEN_LIFETIME)}
            >
              {API_TOKEN_LIFETIMES.map((lifetime) => (
                <option key={lifetimeKey(lifetime)} value={lifetimeKey(lifetime)}>
                  {LIFETIME_LABELS[lifetimeKey(lifetime)]}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary" disabled={issue.isPending}>
            Créer un jeton
          </Button>
          {issue.isError && (
            <p role="alert" className={styles.error}>
              {failureMessage(issue.error)}
            </p>
          )}
        </form>
      )}

      {tokens.isPending && <Skeleton height={48} />}
      {tokens.isError && (
        <LoadErrorState
          error={tokens.error}
          title="Jetons indisponibles"
          onRetry={() => void tokens.refetch()}
        >
          La liste des jetons n’a pas pu être lue.
        </LoadErrorState>
      )}
      {tokens.isSuccess &&
        (tokens.data.length === 0 ? (
          <p className={styles.empty}>Aucun jeton pour l’instant.</p>
        ) : (
          <ul className={styles.list} aria-label="Jetons">
            {tokens.data.map((token) => (
              <li key={token.id} className={styles.item}>
                <div className={styles.itemHead}>
                  <span className={styles.label}>{token.label}</span>
                  <Badge tone={STATUS[token.status].tone}>{STATUS[token.status].label}</Badge>
                </div>
                <span className={styles.meta}>
                  Créé le {formatDate(token.createdAt)} ·{' '}
                  {token.lastUsedAt === null
                    ? 'jamais utilisé'
                    : `utilisé le ${formatShortDateTime(token.lastUsedAt)}`}{' '}
                  ·{' '}
                  {token.revokedAt !== null
                    ? `révoqué le ${formatDate(token.revokedAt)}`
                    : token.expiresAt === null
                      ? 'sans expiration'
                      : `${token.status === 'expired' ? 'expiré' : 'expire'} le ${formatDate(token.expiresAt)}`}
                </span>
                {token.status === 'active' && (
                  <Button
                    size="sm"
                    className={styles.revoke}
                    onClick={() => {
                      revoke.reset()
                      setRevoking(token)
                    }}
                  >
                    Révoquer
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ))}

      <ConfirmDialog
        open={revoking !== null}
        title={`Révoquer « ${revoking?.label ?? ''} » ?`}
        confirmLabel="Révoquer"
        tone="danger"
        pending={revoke.isPending}
        error={revoke.isError ? failureMessage(revoke.error) : null}
        onConfirm={() => {
          if (revoking === null) return
          revoke.mutate(revoking.id, {
            onSuccess: () => {
              setRevoking(null)
            },
          })
        }}
        onCancel={() => {
          setRevoking(null)
        }}
      >
        Les sessions Claude Code qui l’utilisent perdront l’accès dès leur prochaine requête. Cette
        action est définitive.
      </ConfirmDialog>
    </section>
  )
}
