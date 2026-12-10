import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Block, ShipView } from '@dorks/shared'
import { resolveSharedImages } from './ChatBlock'
import { ShipCard } from './ShipCard'

const ID = '0123456789abcdef0123456789abcdef'
const ship = (image?: string): ShipView => ({
  id: 1,
  repo: 'acme/shop',
  number: 42,
  url: 'https://github.com/acme/shop/pull/42',
  baseRef: 'main',
  sha: 'abcdef1234567890',
  status: 'shipped',
  startedAt: 1,
  endedAt: 9,
  stages: [
    { id: 'dep:production', kind: 'deployment', name: 'Deploy to production', state: 'passed', environmentUrl: 'https://shop.example', startedAt: 2, endedAt: 3 },
    { id: 'verify', kind: 'verify', name: 'Verify on production', state: 'passed', detail: 'The cart keeps the coupon.', startedAt: 3, endedAt: 8, ...(image ? { image } : {}) },
  ],
})
const block = (s: ShipView): Extract<Block, { kind: 'ship' }> => ({ kind: 'ship', id: 'ship-1', ship: s, at: 1 }) as Extract<Block, { kind: 'ship' }>

describe("ShipCard: the agent's screenshot of the live page", () => {
  it('resolves the verify stage image id to the server URL', () => {
    const [b] = resolveSharedImages([block(ship(ID))], (id) => `https://srv.example/images/${id}`).blocks as Extract<Block, { kind: 'ship' }>[]
    expect(b!.ship.stages[1]!.image).toBe(`https://srv.example/images/${ID}`)
    expect(resolveSharedImages([block(ship())], (id) => id).blocks[0]).toEqual(block(ship()))
  })
  it('draws it under the note, and nothing without one', () => {
    const html = renderToStaticMarkup(<ShipCard block={block(ship('https://srv.example/shot.png'))} shot={(s) => <img src={s.image} alt="live" />} />)
    expect(html).toContain('data-testid="ship-shot"')
    expect(html).toContain('src="https://srv.example/shot.png"')
    expect(html.indexOf('The cart keeps the coupon.')).toBeLessThan(html.indexOf('ship-shot'))
    expect(renderToStaticMarkup(<ShipCard block={block(ship())} shot={() => <img alt="live" />} />)).not.toContain('ship-shot')
  })
})
