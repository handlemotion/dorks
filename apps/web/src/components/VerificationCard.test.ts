import type { Block, VerificationRun } from '@dorks/shared'
import { describe, expect, it } from 'vite-plus/test'
import { latestVerification, pastReason } from './VerificationCard'

const run = (over: Partial<VerificationRun>): VerificationRun => ({ id: 'r', headSha: 'a'.repeat(40), steps: [], status: 'done', startedAt: 0, ...over })
const check = (outcome: 'passed' | 'failed' | 'blocked', observed: string) => ({ expected: 'It works', observed, evidence: 'GET /', outcome })

describe('past Verification runs', () => {
  it('folds every run but the newest in the whole transcript', () => {
    const card = (id: string): Block => ({ kind: 'verificationRun', id: 'p' + id, run: run({ id }), at: 0 })
    expect(latestVerification([])).toBeUndefined()
    expect(latestVerification([card('a'), { kind: 'user', id: 'u', text: 'again', at: 0 } as Block, card('b')])).toBe('b')
  })

  it('says what stopped a run: its error, the first check that did not pass, else how many passed', () => {
    expect(pastReason(run({ status: 'failed', error: 'The candidate could not start.' }))).toBe('The candidate could not start.')
    expect(pastReason(run({ verdict: 'neutral', observations: [check('passed', 'ok'), check('blocked', 'No S2 here.')] }))).toBe('No S2 here.')
    expect(pastReason(run({ verdict: 'failure', observations: [check('failed', 'It answered 500.')] }))).toBe('It answered 500.')
    expect(pastReason(run({ verdict: 'success', observations: [check('passed', 'ok'), check('passed', 'ok')] }))).toBe('2 checks passed')
  })
})
