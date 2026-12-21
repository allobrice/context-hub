import { TextInput } from '../../components/Field/Field.tsx'
import { fieldHintId } from '../../components/Field/fieldIds.ts'
import styles from './Workspace.module.scss'

export interface WebhookInputProps {
  id: string
  value: string
  onChange: (value: string) => void
}

/**
 * Saisie du webhook Teams, un secret. Pas de `type="password"` : Chrome et Edge ignorent alors
 * `autoComplete="off"` et proposent d'enregistrer l'URL dans le gestionnaire de mots de passe
 * (synchronisé). Champ texte masqué en CSS (`-webkit-text-security`), que les gestionnaires
 * courants (1Password, LastPass, Bitwarden, Dashlane) sont priés d'ignorer.
 */
export function WebhookInput({ id, value, onChange }: WebhookInputProps) {
  return (
    <TextInput
      id={id}
      type="text"
      className={styles.secretInput}
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      data-1p-ignore=""
      data-lpignore="true"
      data-bwignore=""
      data-form-type="other"
      aria-describedby={fieldHintId(id)}
      value={value}
      onChange={(event) => {
        onChange(event.target.value)
      }}
    />
  )
}
