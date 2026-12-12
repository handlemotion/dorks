import { describe, expect, it } from 'vite-plus/test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { Dork } from '@dorks/client'
import { TooltipProvider } from '@dorks/ui/tooltip'
import { OpenSession, Reference, ReferenceRepos, workerHover } from './Reference'

// Outside the app (no client): a reference draws from the link alone, as it does until the worker's and the site's data arrive.
const render = (node: ReactNode, repos: string[] = []) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <OpenSession.Provider value={() => {}}>
        <ReferenceRepos.Provider value={repos}>{node}</ReferenceRepos.Provider>
      </OpenSession.Provider>
    </TooltipProvider>,
  )
const text = (html: string) => html.replace(/<[^>]*>/g, '')

describe('Reference: one inline chip for a worker, a pull request and a link', () => {
  it('draws a worker as its face and title, a button that opens its chat and wraps with the sentence', () => {
    const html = render(<Reference href="dorks-worker:w-1" text="Fix the login flow" />)
    expect(html).toMatch(/^<a role="button" tabindex="0"[^>]*data-testid="reference"[^>]*data-kind="worker"/)
    expect(html).toContain('dork-face')
    expect(text(html)).toBe('Fix the login flow')
  })

  it('draws a pull request as the GitHub mark and its number, with its repository when it is another one', () => {
    const pr = <Reference href="https://github.com/acme/shop/pull/981" text="the checkout fix" />
    const here = render(pr, ['acme/shop'])
    expect(here).toMatch(/^<a[^>]*href="https:\/\/github.com\/acme\/shop\/pull\/981"[^>]*data-kind="github"/)
    expect(here).toContain('target="_blank"')
    expect(here).toContain('<svg viewBox="0 0 16 16"')
    expect(text(here)).toBe('#981')
    expect(text(render(pr, ['acme/site']))).toBe('acme/shop#981')
    expect(text(render(<Reference href="https://github.com/acme/shop/issues/7" text="#7" />))).toBe('#7')
  })

  it("draws any other link as its site's icon (a globe until one is known) and the link's words", () => {
    const html = render(<Reference href="https://docs.example/guide" text="the guide" />)
    expect(html).toMatch(/^<a[^>]*href="https:\/\/docs.example\/guide"[^>]*data-kind="link"/)
    expect(html).toContain('data-testid="reference-globe"')
    expect(html).not.toContain('<img')
    expect(text(html)).toBe('the guide')
    expect(text(render(<Reference href="https://www.docs.example/guide/" text="https://www.docs.example/guide/" />))).toBe('docs.example/guide')
  })

  it('is quiet: no link blue and no underline at rest, and the icon is tied to the first letter so it never ends a line alone', () => {
    for (const html of [
      render(<Reference href="dorks-worker:w-1" text="Fix login" />),
      render(<Reference href="https://github.com/a/b/pull/1" text="#1" />),
      render(<Reference href="https://docs.example/" text="Docs" />),
    ]) {
      const cls = /class="([^"]*)"/.exec(html)![1]!
      expect(cls).not.toContain('text-link')
      expect(cls.split(' ')).toContain('no-underline')
      expect(cls.split(' ')).toContain('hover:underline')
      expect(cls.split(' ')).toContain('inline')
      expect(html).toMatch(/<span class="whitespace-nowrap">.*<\/span>/)
    }
  })

  it('reads a target that is no reference as its words', () => {
    expect(text(render(<Reference href="#top" text="Back to top" />))).toBe('Back to top')
    expect(render(<Reference href="javascript:alert(1)" text="x" />)).not.toContain('href')
  })
})

describe('Reference: what a worker says on hover', () => {
  const worker = (over: Partial<Dork>): Dork => ({ id: 'w1', title: 'Fix login', repo: 'acme/shop', branch: 'fix', provider: 'claude', state: 'idle', archived: false, ...over }) as Dork
  it('leads with what it asks of the owner, so a question is never lost with the card', () => {
    expect(workerHover(worker({ needsAttention: true, attention: { kind: 'agent', text: 'USD or the customer’s currency?' } }))).toBe('Needs you: USD or the customer’s currency?')
  })
  it('says what it is doing, and its pull request', () => {
    expect(workerHover(worker({ state: 'working', statusNote: 'Running the tests', prs: [{ repo: 'acme/shop', number: 12, url: 'https://github.com/acme/shop/pull/12', state: 'open' }] }))).toBe(
      'Working: Running the tests · #12 open',
    )
    expect(workerHover(undefined)).toBeUndefined()
  })

  it('says why a failed worker stopped', () => {
    expect(workerHover(worker({ state: 'error', error: 'The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.' }))).toBe(
      'Failed: The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.',
    )
  })
})
