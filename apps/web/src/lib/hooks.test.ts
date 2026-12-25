import { describe, expect, it } from 'vite-plus/test'
import { hookLine } from './hooks'

const title = (kind: 'closed' | 'review' | 'comment', summary: string) =>
  hookLine({ type: 'notify', kinds: [kind], prs: [{ repo: 'acme/app', number: 71 }], text: `## acme/app#71: Sync\n- ${kind}: ${summary}` }).title

describe('hookLine reads the lines the server writes', () => {
  it('tells a merge from a close', () => {
    expect(title('closed', 'PR #71 was merged.')).toBe('#71 was merged')
    expect(title('closed', 'PR #71 was closed.')).toBe('#71 was closed')
    expect(title('closed', 'Closed without merging')).toBe('#71 was closed')
  })

  it('names the reviewer and what they decided', () => {
    expect(title('review', '@octocat reviewed PR #71: approved (https://x.test).')).toBe('octocat approved #71')
    expect(title('review', '@octocat reviewed PR #71: changes_requested (https://x.test).')).toBe('octocat requested changes on #71')
    expect(title('review', '@octocat reviewed PR #71: commented (https://x.test).')).toBe('Got a review from octocat on #71')
    expect(title('comment', '@octocat commented on PR #71 (https://x.test).')).toBe('Got a comment from octocat on #71')
  })
})
