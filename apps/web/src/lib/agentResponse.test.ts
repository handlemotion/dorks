import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { separateSharedLinks, splitAgentResponse } from './agentResponse'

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

test('separates glued and single-newline shared links onto their own paragraphs', () => {
  assert.equal(separateSharedLinks(`${PR}No action needed on PR #1055.`), `${PR}\n\nNo action needed on PR #1055.`)
  assert.equal(separateSharedLinks(`Done.${PR}`), `Done.\n\n${PR}`)
  assert.equal(separateSharedLinks(`Done.${PR}Next line.`), `Done.\n\n${PR}\n\nNext line.`)
  assert.equal(separateSharedLinks(`${PR}\nFollowed by text on the next line.`), `${PR}\n\nFollowed by text on the next line.`)
  assert.equal(separateSharedLinks(`PR #1055 is merged.\n${PR}`), `PR #1055 is merged.\n\n${PR}`)
  assert.equal(separateSharedLinks(`- First bullet\n${PR}\nNext line`), `- First bullet\n\n${PR}\n\nNext line`)
  assert.equal(separateSharedLinks(`${PR}\n${PR}`), `${PR}\n\n${PR}`)
})

test('keeps inline sentence links, bullet links, and code examples untouched', () => {
  assert.equal(separateSharedLinks(`I opened ${PR} for the checkout fix.`), `I opened ${PR} for the checkout fix.`)
  assert.equal(separateSharedLinks(`See ${PR}.`), `See ${PR}.`)
  assert.equal(separateSharedLinks(`See (${PR}) and **${PR}**.`), `See (${PR}) and **${PR}**.`)
  assert.equal(separateSharedLinks(`- ${PR}\n- Second bullet`), `- ${PR}\n- Second bullet`)
  assert.equal(separateSharedLinks(`Use \`${PR}No action\`.`), `Use \`${PR}No action\`.`)
  const fenced = `\`\`\`md\n${PR}No action\n${PR}\nNext line\n\`\`\``
  assert.equal(separateSharedLinks(fenced), fenced)
})
