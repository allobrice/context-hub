import { useEffect, useState, type Ref, type RefObject } from 'react'

import { MissionNotFoundError } from '@mnemo/domain/missions/errors.ts'
import type { MissionDetail } from '@mnemo/domain/missions/types.ts'

import { LoadErrorState } from '../../../components/LoadErrorState/LoadErrorState.tsx'
import { MissionActionDialogs, type MissionDialog } from '../detail/MissionActionDialogs.tsx'
import { rejectAvailability } from '../detail/missionDetailPresentation.ts'
import { useMissionAction, useMissionPreview, useVisibleDependents } from '../shared/useMissions.ts'
import { MissionPreview, MissionPreviewSkeleton } from './MissionPreview.tsx'
import styles from './MissionsPage.module.scss'

/** Commandes clavier de la page (V, E) relayées à l'aperçu affiché. */
export interface PreviewCommands {
  readonly validate: () => void
  readonly edit: () => void
}

export interface MissionPreviewPaneProps {
  slug: string
  /** Mission affichée après une validation ou un rejet (capturée avant l'action), ou null. */
  next: string | null
  /** La mission a quitté la liste affichée (validée, reprise, modifiée ailleurs). */
  outOfList: boolean
  /** Sous 1100 px : « Retour à la liste ». */
  onBack: (() => void) | null
  /** La mission a été validée : la page passe à `next`. */
  onValidated: (detail: MissionDetail, next: string | null) => void
  /** La mission a été rejetée (supprimée) : la page passe à `next`. */
  onRejected: (next: string | null) => void
  commandsRef: RefObject<PreviewCommands | null>
  titleRef: Ref<HTMLHeadingElement>
}

/** Aperçu de la mission sélectionnée : chargement du détail, actions et dialogs (SPEC-UX §2). */
export function MissionPreviewPane({ slug, ...rest }: MissionPreviewPaneProps) {
  const query = useMissionPreview(slug)
  if (query.data !== undefined) return <LoadedPreview key={slug} detail={query.data} {...rest} />
  if (query.isPending) return <MissionPreviewSkeleton />
  if (query.error instanceof MissionNotFoundError) {
    return (
      <p className={styles.previewEmpty}>
        Cette mission n’existe plus : elle a été rejetée ou son lot a été supprimé.
      </p>
    )
  }
  return (
    <div className={styles.preview}>
      <LoadErrorState
        error={query.error}
        title="Impossible de charger la mission"
        onRetry={() => void query.refetch()}
      >
        Le serveur Mnémosyne n’a pas répondu.
      </LoadErrorState>
    </div>
  )
}

function LoadedPreview({
  detail,
  next,
  outOfList,
  onBack,
  onValidated,
  onRejected,
  commandsRef,
  titleRef,
}: Omit<MissionPreviewPaneProps, 'slug'> & { detail: MissionDetail }) {
  const { mission } = detail
  const action = useMissionAction(mission.slug, mission.updatedAt)
  const dependents = useVisibleDependents(
    mission.slug,
    mission.origin.batchId,
    mission.status === 'draft',
  )
  const [dialog, setDialog] = useState<MissionDialog | null>(null)

  const validate = () => {
    if (mission.status !== 'draft' || action.isPending) return
    const following = next
    // `mutateAsync` et non `mutate` : la file relue retire la mission validée et démonte cet aperçu
    // avant la fin de la mutation, ce qui annulerait le rappel `onSuccess` de `mutate`. L'échec
    // reste affiché par `action.error`.
    action
      .mutateAsync({ kind: 'validate' })
      .then((validated) => {
        if (validated !== null) onValidated(validated, following)
      })
      .catch(() => undefined)
  }
  const edit = () => {
    if (mission.status !== 'draft' && mission.status !== 'ready') return
    action.reset()
    setDialog('edit')
  }
  // Relu à chaque rendu : les raccourcis agissent toujours sur l'état affiché.
  useEffect(() => {
    commandsRef.current = { validate, edit }
    return () => {
      commandsRef.current = null
    }
  })

  return (
    <>
      <MissionPreview
        detail={detail}
        action={action}
        dialogOpen={dialog !== null}
        reject={rejectAvailability({
          isLoading: dependents.isLoading,
          slugs: dependents.data?.map((dependent) => dependent.slug),
        })}
        onValidate={validate}
        onRequest={setDialog}
        onBack={onBack}
        outOfList={outOfList}
        titleRef={titleRef}
      />
      <MissionActionDialogs
        dialog={dialog}
        mission={mission}
        action={action}
        onClose={() => {
          setDialog(null)
        }}
        onRejected={() => {
          onRejected(next)
        }}
      />
    </>
  )
}
