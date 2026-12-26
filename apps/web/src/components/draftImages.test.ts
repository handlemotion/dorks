import { beforeEach, expect, it, vi } from 'vite-plus/test'

const storage = new Map<string, string>()

beforeEach(() => {
  storage.clear()
  vi.resetModules()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
  })
})

it('keeps the uploaded images of a draft across a reload, each in its own chat', async () => {
  const before = await import('./ChatComposer')
  before.restoreAttachments('chat-1', [{ id: 'img-1', name: 'shot.png', preview: 'https://example.test/images/img-1' }])

  vi.resetModules()
  const after = await import('./ChatComposer')
  expect(after.draftFiles('chat-1')).toMatchObject([{ name: 'shot.png', imageId: 'img-1', state: 'done', preview: 'https://example.test/images/img-1' }])
  expect(after.draftFiles('chat-2')).toEqual([])
})

it('puts a refused message back without dropping what was typed since', async () => {
  const { putBack } = await import('../lib/draft')
  expect(putBack('first')('')).toBe('first')
  expect(putBack('first')('second')).toBe('first\nsecond')
})
