import { describe, expect, it } from 'vite-plus/test'
import { composerPlaceholder, isDork, screenChrome, screenKind } from './screenKind'

describe('screenKind', () => {
  it('reads a top-level nerd as a dork', () => {
    expect(screenKind({ mode: 'nerd' })).toBe('dork')
    expect(screenKind({ mode: 'nerd', parentId: null })).toBe('dork')
    expect(isDork({ mode: 'nerd' })).toBe(true)
  })

  it('reads a dork’s worker, a coding session and an older session with no mode as workers', () => {
    expect(screenKind({ mode: 'code', parentId: 'dewey' })).toBe('worker')
    // A worker keeps the mode its dork gave it: one with a parent is a worker whatever its mode.
    expect(screenKind({ mode: 'nerd', parentId: 'dewey' })).toBe('worker')
    expect(screenKind({ mode: 'code' })).toBe('worker')
    expect(screenKind({})).toBe('worker')
  })

  it('gives each kind its own chrome and none of the other’s', () => {
    expect(screenChrome({ mode: 'nerd' })).toMatchObject({ look: 'messages', header: 'pill', toc: false, end: 'typing', details: 'crew', face: 'none', composer: 'message' })
    expect(screenChrome({ mode: 'code', parentId: 'dewey' })).toMatchObject({ look: 'transcript', header: 'title', toc: true, end: 'status', details: 'chat', face: 'ball', composer: 'steer' })
  })

  it('messages a dork by name, even while it works, and lets a worker be steered', () => {
    const steer = 'Enter to send now, ⌥ Enter to queue'
    expect(composerPlaceholder(screenChrome({ mode: 'nerd' }), 'Dewey', steer)).toBe('Message Dewey')
    expect(composerPlaceholder(screenChrome({ mode: 'nerd' }), 'Dewey', undefined)).toBe('Message Dewey')
    expect(composerPlaceholder(screenChrome({ mode: 'code', parentId: 'dewey' }), 'Fix the bridge', steer)).toBe(steer)
    expect(composerPlaceholder(screenChrome({ mode: 'code' }), 'Fix the bridge', undefined)).toBeUndefined()
  })
})
