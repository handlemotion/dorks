import { describe, expect, it } from 'vite-plus/test'
import type { Block } from '@dorks/shared'
import { sentryIssueOf } from './sentryIssue'

const user = (text: string): Block => ({ kind: 'user', id: 'u', text })

describe('sentryIssueOf', () => {
  it('reads the issue a routine linked in the first message', () => {
    expect(sentryIssueOf([user('Investigate https://acme.sentry.io/issues/4518/?project=2 please')])).toEqual({ url: 'https://acme.sentry.io/issues/4518/', id: '4518' })
    expect(sentryIssueOf([user('see https://sentry.io/organizations/acme/issues/77')])?.id).toBe('77')
  })
  it('finds none in a plain message', () => expect(sentryIssueOf([user('fix the bug')])).toBeUndefined())
})
