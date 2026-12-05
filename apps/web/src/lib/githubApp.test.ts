import { expect, it, vi } from 'vite-plus/test'
import { ApiError } from '@dorks/client'

const shown = vi.hoisted(() => [] as { message: string; action?: { label: string } }[])
vi.mock('sonner', () => ({ toast: { error: (message: string, opts?: { action?: { label: string } }) => shown.push({ message, action: opts?.action }) } }))
const { showAuthorizeGithub } = await import('./githubApp')

const refusal = (message: string) => new ApiError(412, { code: 'onboarding_incomplete', message })
const github = (memberAccount: string | null | undefined) => ({ admin: false, connection: { configured: true, app: 'dorks-agents', installations: [], memberAccount } })
const actions = {} as never
const NEEDS_GITHUB = 'Authorize your GitHub account in Settings › Organization so your sessions commit and open pull requests as you.'

// The gate on a repository session offers Authorize in place, and only when the member's own account is what is missing.
it('a missing GitHub account shows Authorize; any other refusal is left to the caller', () => {
  expect(showAuthorizeGithub(refusal(NEEDS_GITHUB), github(null), actions)).toBe(true)
  expect(shown).toEqual([{ message: NEEDS_GITHUB, action: expect.objectContaining({ label: 'Authorize' }) }])
  expect(showAuthorizeGithub(refusal(NEEDS_GITHUB), github('octocat'), actions)).toBe(false)
  expect(showAuthorizeGithub(refusal(NEEDS_GITHUB), github(undefined), actions)).toBe(false)
  expect(showAuthorizeGithub(refusal('Add a Claude token first.'), github(null), actions)).toBe(false)
  expect(showAuthorizeGithub(new ApiError(400, { code: 'invalid', message: NEEDS_GITHUB }), github(null), actions)).toBe(false)
  expect(showAuthorizeGithub(refusal(NEEDS_GITHUB), null, actions)).toBe(false)
  expect(shown).toHaveLength(1)
})
