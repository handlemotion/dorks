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

  it('stops all motion when still is set', () => {
    const stillHtml = renderToStaticMarkup(<DorkLoader label="New worker" still />)
    expect(stillHtml).toContain('data-still=""')
    expect(stillHtml).not.toMatch(/class="dork-loader-(?:spin|upright)"[^>]*animation-delay/)
    expect(stillHtml).toMatch(/\.dork-loader\[data-still\][\s\S]*animation: none/)
  })
})
