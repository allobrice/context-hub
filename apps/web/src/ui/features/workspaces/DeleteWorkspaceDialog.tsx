import { useId, useState } from 'react'

import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.tsx'
import { Field, TextInput } from '../../components/Field/Field.tsx'
import { failureOf } from '../../lib/errors.ts'
import { useDeleteWorkspace } from './useWorkspaces.ts'

/**
 * Suppression définitive d'un workspace fermé : irréversible, donc la confirmation demande de
 * retaper le slug. Le serveur refuse tant qu'une mission vivante y est rattachée.
 */
export function DeleteWorkspaceDialog({
  slug,
  title,
  open,
  onClose,
}: {
  slug: string
  title: string
  open: boolean
  onClose: () => void
}) {
  const inputId = useId()
  const [typed, setTyped] = useState('')
  const remove = useDeleteWorkspace(slug)
  const cancel = () => {
    setTyped('')
    remove.reset()
    onClose()
  }
  return (
    <ConfirmDialog
      open={open}
      tone="danger"
      title="Supprimer le workspace ?"
      confirmLabel="Supprimer le workspace"
      confirmDisabled={typed !== slug}
      pending={remove.isPending}
      error={failureOf(remove.error)}
      onCancel={cancel}
      onConfirm={() => {
        remove.mutate()
      }}
    >
      <p>
        « {title} » sera supprimé définitivement, avec son journal, ses membres et ses contextes
        liés. Les missions closes qui y étaient rattachées sont conservées, détachées.
      </p>
      <Field label={`Retapez « ${slug} » pour confirmer`} htmlFor={inputId}>
        <TextInput
          id={inputId}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setTyped(event.target.value)
          }}
        />
      </Field>
    </ConfirmDialog>
  )
}
