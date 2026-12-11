import { useState } from 'react'

import styles from './UserAvatar.module.scss'

export interface UserAvatarProps {
  readonly name: string
  /** Avatar distant (GitHub) ; null : initiales. */
  readonly avatarUrl: string | null
}

function initials(name: string): string {
  return name.slice(0, 2).toUpperCase()
}

/**
 * Avatar décoratif de l'utilisateur (le nom est affiché à côté) : l'image si elle existe, sinon les
 * initiales, y compris quand l'image ne se charge pas (réseau, CSP).
 */
export function UserAvatar({ name, avatarUrl }: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const showImage = avatarUrl !== null && avatarUrl !== failedUrl
  return (
    <span className={styles.avatar} aria-hidden="true">
      {showImage ? (
        <img
          className={styles.image}
          src={avatarUrl}
          alt=""
          width={26}
          height={26}
          referrerPolicy="no-referrer"
          onError={() => {
            setFailedUrl(avatarUrl)
          }}
        />
      ) : (
        initials(name)
      )}
    </span>
  )
}
