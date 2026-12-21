import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { splitAgentResponse } from './agentResponse'

const PR = '[Host web app on dorks.build](https://github.com/handlemotion/dorks/pull/1055 "dorks-link")'

test('moves inline screenshots to bottom attachments and keeps shared links inline in prose', () => {
  const text = [
    PR,
    '',
    '- Same-edge hosting: `apps/site` builds `@dorks/web`.',
    '- Verified: unit tests and live cookie auth.',
    '',
    '![Sign in to Dorks](https://img.example/1.png) Preview: [box-node-ef7070.on.boat.dev](https://box-node-ef7070.on.boat.dev)',
  ].join('\n')

  const result = splitAgentResponse(text)
  assert.equal(
    result.body,
    [
      PR,
      '',
      '- Same-edge hosting: `apps/site` builds `@dorks/web`.',
      '- Verified: unit tests and live cookie auth.',
      '',
      'Preview: [box-node-ef7070.on.boat.dev](https://box-node-ef7070.on.boat.dev)',
    ].join('\n'),
  )
  assert.deepEqual(result.images, [{ src: 'https://img.example/1.png', alt: 'Sign in to Dorks' }])
})

test('deduplicates repeated images within the same message', () => {
  const result = splitAgentResponse(`See ${PR}.\n\n![Shot](https://img.example/a.png)\n\n![Shot again](https://img.example/a.png)`)
  assert.equal(result.body, `See ${PR}.`)
  assert.deepEqual(result.images, [{ src: 'https://img.example/a.png', alt: 'Shot' }])
})

test('leaves images inside fenced code blocks and inline code untouched', () => {
  const text = [`Use \`![alt](https://img.example/x.png)\` and \`${PR}\`.`, '', '```md', '![inside](https://img.example/y.png)', PR, '```'].join('\n')

  const result = splitAgentResponse(text)
  assert.equal(result.body, text)
  assert.deepEqual(result.images, [])
})

test('drops bullet lines that only held an image, and keeps text on mixed bullet lines', () => {
  const text = ['- ![a](https://img.example/a.png)', `- ${PR}`, '- ![b](https://img.example/b.png) Kept note'].join('\n')
  const result = splitAgentResponse(text)
  assert.equal(result.body, [`- ${PR}`, '- Kept note'].join('\n'))
  assert.deepEqual(result.images, [
    { src: 'https://img.example/a.png', alt: 'a' },
    { src: 'https://img.example/b.png', alt: 'b' },
  ])
})

test('holds back an incomplete trailing image while streaming', () => {
  const result = splitAgentResponse('Checking the page now.\n\n![Sign in](dorks-image:abc', true)
  assert.equal(result.body, 'Checking the page now.')
  assert.deepEqual(result.images, [])
})
