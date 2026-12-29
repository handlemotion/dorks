import { describe, expect, it } from 'vite-plus/test'
import type { Block } from '@dorks/shared'
import type { AgentBlock } from './chatWork'
import { dorkComposing, threadSaid } from './dorkThread'

let n = 0
const user = (text: string): Block => ({ kind: 'user', id: `u${++n}`, text, at: 0 })
const say = (text: string, streaming = false): AgentBlock => ({ kind: 'assistant', id: `a${++n}`, text, streaming })
const tool = (name = 'Bash', status: 'running' | 'ok' | 'error' = 'ok'): AgentBlock => ({ kind: 'tool', id: `t${++n}`, name, summary: name, status })
const end = (): AgentBlock => ({ kind: 'turn', id: `e${++n}`, outcome: 'done', durationMs: 1, at: 0 })
const shown = (blocks: AgentBlock[], running = false) => blocks.filter((b) => threadSaid(blocks, running).has(b.id)).map((b) => (b as { text: string }).text)

describe('threadSaid: what a dork thread draws', () => {
  it('draws only the rewrite of a message the Stop hook sent back (Claude: one turn)', () => {
    const blocks = [say('PR #804 is still open, CI pending. ' + 'More status. '.repeat(30)), say('PR #804 is green.'), end()]
    expect(shown(blocks)).toEqual(['PR #804 is green.'])
  })

  it('draws only the rewrite when it runs as a turn of its own (Codex and the others)', () => {
    expect(shown([say('A wall of text.'), end(), say('Short.'), end()])).toEqual(['Short.'])
  })

  it('draws nothing when the rewrite is (pass)', () => {
    expect(shown([say('PR #804 is still open, CI is pending.'), say('(pass)'), end()])).toEqual([])
  })

  it('keeps a short ack with the first tool call, and drops narration between tool calls', () => {
    const blocks = [
      say('On it.'),
      tool('dork_create'),
      say("The pr804 branch is only a local copy of the worker's branch, so I'll delete it."),
      tool(),
      say('Done: PR #804 is merged and deployed.'),
      end(),
    ]
    expect(shown(blocks)).toEqual(['On it.', 'Done: PR #804 is merged and deployed.'])
  })

  it('drops long text before the first tool call', () => {
    const long = 'I looked at the worker report and I think the right move now is to fetch its branch and check the diff myself first.'
    expect(shown([say(long), tool(), say('The diff is clean.'), end()])).toEqual(['The diff is clean.'])
  })

  it('draws the last narration when a turn ends with nothing said after its last tool call', () => {
    expect(shown([say('PR #42 is merged, so I archived the worker that opened it.'), tool('dork_archive'), end()])).toEqual(['PR #42 is merged, so I archived the worker that opened it.'])
  })

  it('holds the message the dork is on while it works, and draws it once the turn ends', () => {
    const answer = say('PR #804 is green.')
    expect(shown([answer], true)).toEqual([])
    expect(shown([answer, end()], true)).toEqual(['PR #804 is green.'])
    expect(shown([answer])).toEqual(['PR #804 is green.'])
  })

  it('keeps separate turns that something came between, such as a worker report', () => {
    const report: AgentBlock = { kind: 'crew', id: 'c1', direction: 'in', peer: { id: 'w', title: 'W' }, note: false, text: 'done', at: 0 }
    expect(shown([say('Got a worker on it.'), end(), report, say('Fixed: PR #42 is green.'), end()])).toEqual(['Got a worker on it.', 'Fixed: PR #42 is green.'])
  })

  it('never draws silence, and holds a reply that could still spell it', () => {
    expect(shown([say('(pass)'), end()])).toEqual([])
    expect(shown([say('(pa', true)])).toEqual([])
  })
})

describe('dorkComposing: when the typing dots show', () => {
  it('shows while starting a fresh reply or typing an opening confirmation', () => {
    expect(dorkComposing([user('me? u do it')])).toBe(true)
    expect(dorkComposing([user('me? u do it'), say('On it.', true)])).toBe(true)
  })

  it('hides while tools run behind the scenes and between sequential tool calls', () => {
    expect(dorkComposing([user('me? u do it'), say('On it.'), tool('mcp__stripe__create_coupon', 'running')])).toBe(false)
    expect(dorkComposing([user('me? u do it'), say('On it.'), tool('mcp__stripe__create_coupon', 'ok')])).toBe(false)
    expect(dorkComposing([user('me? u do it'), say('On it.'), tool('mcp__stripe__create_coupon', 'ok'), tool('mcp__stripe__create_promo', 'running')])).toBe(false)
  })

  it('shows again once tools finish and the dork starts typing its reply', () => {
    expect(dorkComposing([user('me? u do it'), say('On it.'), tool('mcp__stripe__create_coupon', 'ok'), say('Done, code is WOK100.', true)])).toBe(true)
  })

  it('stays hidden when the reply after tools is silence or a tool is still running', () => {
    expect(dorkComposing([user('thanks'), tool('message_react', 'ok'), say('(pass)', true)])).toBe(false)
    expect(dorkComposing([user('thanks'), tool('message_react', 'ok'), say('(pa', true)])).toBe(false)
    expect(dorkComposing([user('me? u do it'), tool('mcp__stripe__create_coupon', 'running'), say('Working on it', true)])).toBe(false)
  })

  it('ignores tools from earlier completed turns and hides while waiting on an owner prompt', () => {
    expect(dorkComposing([user('first'), tool('Bash', 'ok'), say('Done.'), end(), user('second')])).toBe(true)
    const pendingQuestion: Block = { kind: 'question', id: 'q1', questions: [], status: 'pending', at: 0 }
    expect(dorkComposing([user('pick one'), pendingQuestion])).toBe(false)
  })
})
