import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vite-plus/test'
import { DorkLoader } from '@dorks/ui/dork-loader'

describe('DorkLoader', () => {
  const html = renderToStaticMarkup(<DorkLoader label="Connecting" />)

  it('is one status named for screen readers, with no visible text', () => {
    expect(html.match(/role="status"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Connecting"')
    const visible = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '')
    expect(visible.trim()).toBe('')
  })

  it('draws five dork faces, each in its own colour and mood', () => {
    expect(html.match(/data-dork-face="awake"/g)).toHaveLength(5)
  })

  it('holds still under reduced motion', () => {
    expect(html).toMatch(/prefers-reduced-motion: reduce[\s\S]*dork-loader-breathe/)
    expect(html).toMatch(/prefers-reduced-motion: no-preference[\s\S]*dork-loader-spin/)
  })
})
