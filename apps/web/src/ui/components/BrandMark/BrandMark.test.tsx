import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { BrandMark } from './BrandMark.tsx'

function renderMark(...args: Parameters<typeof BrandMark>) {
  const { container } = render(<BrandMark {...args[0]} />)
  const svg = container.querySelector('svg')
  if (svg === null) throw new Error('BrandMark doit rendre un <svg>')
  return {
    svg,
    rays: svg.querySelectorAll('line').length,
    circles: svg.querySelectorAll('circle').length,
  }
}

describe('BrandMark', () => {
  it('rend les points sans rayons sous 24 px (16 px : repli B1)', () => {
    expect(renderMark({ size: 16 })).toMatchObject({ rays: 0, circles: 9 })
  })

  it('rend les rayons à partir de 24 px (28 px : marque B2)', () => {
    expect(renderMark({ size: 24 })).toMatchObject({ rays: 8, circles: 9 })
    expect(renderMark({ size: 28 })).toMatchObject({ rays: 8, circles: 9 })
  })

  it('respecte une variante forcée, quelle que soit la taille', () => {
    expect(renderMark({ size: 16, variant: 'rays' }).rays).toBe(8)
    expect(renderMark({ size: 96, variant: 'dots' }).rays).toBe(0)
  })

  it('affiche la taille demandée sur la grille 64 × 64', () => {
    const { svg } = renderMark({ size: 48 })
    expect(svg).toHaveAttribute('width', '48')
    expect(svg).toHaveAttribute('height', '48')
    expect(svg).toHaveAttribute('viewBox', '0 0 64 64')
  })

  it('est décoratif par défaut', () => {
    const { svg } = renderMark({ size: 28 })
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('focusable', 'false')
    expect(svg).not.toHaveAttribute('role')
  })

  it('est annoncé comme image avec un libellé', () => {
    const { svg } = renderMark({ size: 28, label: 'Mnémosyne' })
    expect(screen.getByRole('img', { name: 'Mnémosyne' })).toBe(svg)
    expect(svg).not.toHaveAttribute('aria-hidden')
  })
})
