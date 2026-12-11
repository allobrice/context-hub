import styles from './BrandMark.module.scss'

/** `rays` : marque B2 (rayons vers le hub) ; `dots` : repli B1, lisible aux petites tailles. */
export type BrandMarkVariant = 'rays' | 'dots'

export interface BrandMarkProps {
  /** Côté affiché, en px. */
  size: number
  /** Par défaut : `rays` à partir de 24 px, `dots` en dessous (design/brand/README.md). */
  variant?: BrandMarkVariant
  /** Sans libellé, la marque est décorative (aria-hidden). Avec, elle est annoncée (role="img"). */
  label?: string
  className?: string | undefined
}

/** En dessous, les rayons deviennent illisibles. */
const RAYS_MIN_SIZE = 24

// Géométrie de design/brand/svg/mark-rays-light.svg (grille 64 × 64), dans l'ordre du fichier.
const HUB = { cx: 32, cy: 32, r: 8 } as const
const SATELLITE_R = 5.5
const SATELLITES = [
  [15, 15],
  [32, 15],
  [49, 15],
  [15, 32],
  [49, 32],
  [15, 49],
  [32, 49],
  [49, 49],
] as const

function defaultVariant(size: number): BrandMarkVariant {
  return size >= RAYS_MIN_SIZE ? 'rays' : 'dots'
}

/** Marque de Mnémosyne : huit sessions reliées au hub (--brand-mark-fg, --brand-mark-accent). */
export function BrandMark({
  size,
  variant = defaultVariant(size),
  label,
  className,
}: BrandMarkProps) {
  const a11y =
    label === undefined
      ? { 'aria-hidden': true, focusable: false }
      : { role: 'img', 'aria-label': label }
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} {...a11y}>
      {variant === 'rays' && (
        <g className={styles.rays}>
          {SATELLITES.map(([x, y]) => (
            <line key={`${x}-${y}`} x1={HUB.cx} y1={HUB.cy} x2={x} y2={y} />
          ))}
        </g>
      )}
      <g className={styles.satellites}>
        {SATELLITES.map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={SATELLITE_R} />
        ))}
      </g>
      <circle className={styles.hub} cx={HUB.cx} cy={HUB.cy} r={HUB.r} />
    </svg>
  )
}
