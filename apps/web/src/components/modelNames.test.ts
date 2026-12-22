import { describe, expect, it } from 'vite-plus/test'
import { pickedModelName } from './ChatComposer'

const opus = (version: string) => ({ model: 'opus', name: 'Opus', resolved: `claude-opus-${version}`, efforts: ['high' as const] })
const picker = (choices: ReturnType<typeof opus>[]) => ({ choices, model: 'opus', onChange: () => {} })

describe('Claude model names', () => {
  it('come from the server, so a version newer than this build shows', () => {
    expect(pickedModelName('claude', picker([]), { claude: [opus('9-1')] })).toBe('Claude Opus 9.1')
  })
  it('come from a running session first: the version its CLI really runs', () => {
    expect(pickedModelName('claude', picker([opus('5-5')]), { claude: [opus('5-6')] })).toBe('Claude Opus 5.5')
  })
})
