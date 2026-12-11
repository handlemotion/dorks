import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChatSummary } from './ChatSummary'

describe('ChatSummary', () => {
  it('shows the full line with zeros before the worker has reported anything', () => {
    const html = renderToStaticMarkup(<ChatSummary heading="Fix the login loop" stats={{ workedMs: 0 }} used={0} />)
    expect(html).toContain('0s')
    expect(html).toContain('0 tokens')
    expect(html).toContain('$0.00')
    expect(html).toContain('progressbar')
  })
})
