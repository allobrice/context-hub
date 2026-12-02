import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'

import styles from './Tooltip.module.scss'

/** Props à étaler sur l'élément déclencheur, qui doit rester focusable. */
export interface TooltipTriggerProps {
  /** Absent quand il n'y a rien à dire (`content` null). */
  'aria-describedby'?: string
  onMouseEnter: () => void
  onMouseLeave: () => void
  onFocus: () => void
  onBlur: () => void
  /** Échap masque l'info-bulle sans déplacer le focus (WCAG 1.4.13). */
  onKeyDown: (event: KeyboardEvent) => void
}

export interface TooltipProps {
  /**
   * `null` : pas d'info-bulle, mais le déclencheur reste rendu au même endroit. Un bouton qui
   * devient disponible (ou indisponible) garde ainsi son nœud DOM, et le focus clavier.
   */
  content: string | null
  children: (trigger: TooltipTriggerProps) => ReactNode
}

/**
 * Info-bulle au survol et au focus, masquable par Échap (WCAG 1.4.13).
 * Pour un bouton indisponible, utiliser `aria-disabled` plutôt que `disabled` : un bouton
 * `disabled` ne reçoit ni focus ni survol, et l'info-bulle serait inaccessible.
 */
export function Tooltip({ content, children }: TooltipProps) {
  const [visible, setVisible] = useState(false)
  const id = useId()
  const show = () => {
    setVisible(true)
  }
  const hide = () => {
    setVisible(false)
  }

  return (
    <span className={styles.tooltip}>
      {children({
        ...(content === null ? {} : { 'aria-describedby': id }),
        onMouseEnter: show,
        onMouseLeave: hide,
        onFocus: show,
        onBlur: hide,
        onKeyDown: (event) => {
          if (event.key === 'Escape') hide()
        },
      })}
      {content !== null && (
        <span id={id} role="tooltip" className={styles.bubble} hidden={!visible}>
          {content}
        </span>
      )}
    </span>
  )
}
