import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import type { Block } from '@dorks/shared'
import { firstLinkCardBlocks, splitAgentResponse } from './agentResponse'

const PR = '[Host web app on dorks.build](https://github.com/handlemotion/dorks/pull/1055 "dorks-link")'

test('moves a top link card and inline screenshot to bottom attachments without wrapping text beside the image', () => {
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
    ['- Same-edge hosting: `apps/site` builds `@dorks/web`.', '- Verified: unit tests and live cookie auth.', '', 'Preview: [box-node-ef7070.on.boat.dev](https://box-node-ef7070.on.boat.dev)'].join('\n'),
  )
  assert.deepEqual(result.images, [{ src: 'https://img.example/1.png', alt: 'Sign in to Dorks' }])
  assert.deepEqual(result.links, [{ url: 'https://github.com/handlemotion/dorks/pull/1055', text: 'Host web app on dorks.build' }])
})

test('demotes a link card inside a sentence to a plain link in prose and moves the card to attachments', () => {
  const result = splitAgentResponse(`Opened ${PR} for review.\n\nCI is green.`)
  assert.equal(result.body, 'Opened [Host web app on dorks.build](https://github.com/handlemotion/dorks/pull/1055) for review.\n\nCI is green.')
  assert.deepEqual(result.links, [{ url: 'https://github.com/handlemotion/dorks/pull/1055', text: 'Host web app on dorks.build' }])
})

test('deduplicates repeated images and link cards within the same message', () => {
  const result = splitAgentResponse(`See ${PR}.\n\n${PR}\n\n![Shot](https://img.example/a.png)\n\n![Shot again](https://img.example/a.png)`)
  assert.equal(result.body, 'See [Host web app on dorks.build](https://github.com/handlemotion/dorks/pull/1055).')
  assert.deepEqual(result.images, [{ src: 'https://img.example/a.png', alt: 'Shot' }])
  assert.deepEqual(result.links, [{ url: 'https://github.com/handlemotion/dorks/pull/1055', text: 'Host web app on dorks.build' }])
})

test('leaves images and link cards inside fenced code blocks and inline code untouched', () => {
  const text = [
    `Use \`![alt](https://img.example/x.png)\` and \`${PR}\`.`,
    '',
    '```md',
    '![inside](https://img.example/y.png)',
    PR,
    '```',
  ].join('\n')

  const result = splitAgentResponse(text)
  assert.equal(result.body, text)
  assert.deepEqual(result.images, [])
  assert.deepEqual(result.links, [])
})

test('drops bullet lines that only held an image or link card, and keeps text on mixed bullet lines', () => {
  const text = ['- ![a](https://img.example/a.png)', `- ${PR}`, '- ![b](https://img.example/b.png) Kept note'].join('\n')
  const result = splitAgentResponse(text)
  assert.equal(result.body, '- Kept note')
  assert.deepEqual(result.images, [
    { src: 'https://img.example/a.png', alt: 'a' },
    { src: 'https://img.example/b.png', alt: 'b' },
  ])
  assert.deepEqual(result.links, [{ url: 'https://github.com/handlemotion/dorks/pull/1055', text: 'Host web app on dorks.build' }])
})

test('holds back an incomplete trailing image while streaming', () => {
  const result = splitAgentResponse('Checking the page now.\n\n![Sign in](dorks-image:abc', true)
  assert.equal(result.body, 'Checking the page now.')
  assert.deepEqual(result.images, [])
})

test('firstLinkCardBlocks records only the first assistant block that attached each URL', () => {
  const blocks: Block[] = [
    { kind: 'assistant', id: 'a1', text: `Shipped.\n\n${PR}`, streaming: false },
    { kind: 'assistant', id: 'a2', text: `No action needed.\n\n${PR}`, streaming: false },
    { kind: 'assistant', id: 'a3', text: `Merged.\n\n${PR}\n\n[Docs](https://dorks.build/docs "dorks-link")`, streaming: false },
  ]
  const first = firstLinkCardBlocks(blocks)
  assert.equal(first.get('https://github.com/handlemotion/dorks/pull/1055'), 'a1')
  assert.equal(first.get('https://dorks.build/docs'), 'a3')
})
