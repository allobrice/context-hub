import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { UserAvatar } from './UserAvatar.tsx'

const URL = 'https://avatars.githubusercontent.com/u/583231?s=64&v=4'

describe('UserAvatar', () => {
  it('sans avatar : les initiales', () => {
    const { container } = render(<UserAvatar name="Brice" avatarUrl={null} />)
    expect(container).toHaveTextContent('BR')
    expect(container.querySelector('img')).toBeNull()
  })

  it('avec avatar : l’image décorative, sans initiales', () => {
    const { container } = render(<UserAvatar name="Brice" avatarUrl={URL} />)
    const image = container.querySelector('img')
    expect(image).toHaveAttribute('src', URL)
    expect(image).toHaveAttribute('alt', '')
    expect(container).not.toHaveTextContent('BR')
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('image en échec : retombe sur les initiales', () => {
    const { container } = render(<UserAvatar name="Brice" avatarUrl={URL} />)
    const image = container.querySelector('img')
    if (image === null) throw new Error('image attendue')
    fireEvent.error(image)
    expect(container.querySelector('img')).toBeNull()
    expect(container).toHaveTextContent('BR')
  })
})
