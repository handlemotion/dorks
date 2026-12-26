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

  it('says how the owner answered a merge or setup card, with the reason it failed', () => {
    const line = (source: 'merge' | 'approval', text: string) => hookLine({ type: 'notify', kinds: [], prs: source === 'merge' ? [{ repo: 'acme/app', number: 71 }] : [], text, source }).title
    expect(line('merge', 'The user chose not to merge acme/app#71 for now. Leave it open.')).toBe('Declined merge for #71')
    expect(line('merge', 'The user approved merging acme/app#71, but it did not merge: Required checks are failing. Fix what that names (pull in the base).')).toBe(
      'Merge failed for #71: Required checks are failing.',
    )
    expect(line('approval', 'The user allowed: Switch to GPT-5.5. It runs from the next turn. Tell them in a few words that it is done.')).toBe('Allowed: Switch to GPT-5.5')
    expect(line('approval', "The user denied your request: Switch to GPT-5.5. Leave it as it is, and don't ask again.")).toBe('Denied: Switch to GPT-5.5')
    expect(line('approval', 'The user allowed "Add Linear", but it failed: No such server. Fix what that names and ask again, or tell the user.')).toBe(
      'Setup change failed: Add Linear (No such server.)',
    )
  })

  it('names the reviewer and what they decided', () => {
    expect(title('review', '@octocat reviewed PR #71: approved (https://x.test).')).toBe('octocat approved #71')
    expect(title('review', '@octocat reviewed PR #71: changes_requested (https://x.test).')).toBe('octocat requested changes on #71')
    expect(title('review', '@octocat reviewed PR #71: commented (https://x.test).')).toBe('Got a review from octocat on #71')
    expect(title('comment', '@octocat commented on PR #71 (https://x.test).')).toBe('Got a comment from octocat on #71')
  })
})
