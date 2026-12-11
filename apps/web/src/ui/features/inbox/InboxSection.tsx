import type { ReactNode, Ref } from 'react'
import { useId } from 'react'

import { LoadErrorState } from '../../components/LoadErrorState/LoadErrorState.tsx'
import { Skeleton } from '../../components/Skeleton/Skeleton.tsx'
import styles from './Inbox.module.scss'

interface InboxSectionProps {
  readonly title: string
  readonly count?: number
  readonly badge?: ReactNode
  /** Reçoit le focus quand l'élément actif disparaît (mission validée). */
  readonly headingRef?: Ref<HTMLHeadingElement>
  readonly children: ReactNode
}

/** Une section de l'accueil : titre, compteur, pastille éventuelle, puis son contenu. */
export function InboxSection({ title, count, badge, headingRef, children }: InboxSectionProps) {
  const headingId = useId()
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <div className={styles.sectionHead}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.sectionTitle}>
          {title}
          {count !== undefined && <span className={styles.sectionCount}>{count}</span>}
        </h2>
        {badge}
      </div>
      {children}
    </section>
  )
}

/** Chargement d'une section : son titre reste lisible, son contenu est esquissé. */
export function SectionSkeleton({ title }: { readonly title: string }) {
  return (
    <InboxSection title={title}>
      <div className={styles.card} aria-busy="true">
        <span className="visually-hidden">Chargement de « {title} »…</span>
        {[0, 1].map((row) => (
          <div key={row} className={styles.row} aria-hidden="true">
            <Skeleton width="60%" height={14} />
            <Skeleton width="25%" height={12} />
          </div>
        ))}
      </div>
    </InboxSection>
  )
}

/** Échec d'une section : les autres restent utilisables (SPEC-UX §1). */
export function SectionError({
  title,
  error,
  onRetry,
}: {
  readonly title: string
  readonly error: unknown
  readonly onRetry: () => void
}) {
  return (
    <InboxSection title={title}>
      <LoadErrorState error={error} title={`« ${title} » n’a pas pu être chargé`} onRetry={onRetry}>
        Le reste de la page reste utilisable.
      </LoadErrorState>
    </InboxSection>
  )
}
