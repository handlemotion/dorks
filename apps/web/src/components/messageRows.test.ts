import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { albumLines, groupImages, messageRows } from './ChatBlock'

const kinds = (text: string, streaming = false) => messageRows(text, streaming).map((r) => [r.kind, r.text])

test('a table is its own row, out of the bubble, with the words around it in bubbles', () => {
  const text = 'Fair. I split the rest off:\n\n| Worker | Owns |\n| --- | --- |\n| Header | panel width |\n| Faces | alignment |\n\nI will report as PRs land.'
  assert.deepEqual(kinds(text), [
    ['text', 'Fair. I split the rest off:'],
    ['table', '| Worker | Owns |\n| --- | --- |\n| Header | panel width |\n| Faces | alignment |'],
    ['text', 'I will report as PRs land.'],
  ])
})

test('a code block is its own row; a table inside it stays code', () => {
  const text = 'Run this:\n\n```sh\n| not | a table |\n|---|---|\npnpm check\n```\nThen tell me.'
  assert.deepEqual(kinds(text), [
    ['text', 'Run this:'],
    ['code', '```sh\n| not | a table |\n|---|---|\npnpm check\n```'],
    ['text', 'Then tell me.'],
  ])
})

test('images, tables and text keep their order', () => {
  const text = 'Before:\n![before](a.png)\n| a | b |\n|---|---|\n| 1 | 2 |'
  assert.deepEqual(
    messageRows(text).map((r) => r.kind),
    ['text', 'image', 'table'],
  )
})

test('a line with a pipe that is not a table stays in the bubble', () => {
  assert.deepEqual(kinds('Use a | b in the shell.'), [['text', 'Use a | b in the shell.']])
})

test('a code block still being written is already its own row', () => {
  assert.deepEqual(
    messageRows('Here:\n```ts\nconst a = 1', true).map((r) => r.kind),
    ['text', 'code'],
  )
})

test('a fence closed by a longer fence ends there', () => {
  assert.deepEqual(kinds('Run:\n```sh\npnpm check\n````\nThen tell me.'), [
    ['text', 'Run:'],
    ['code', '```sh\npnpm check\n````'],
    ['text', 'Then tell me.'],
  ])
})

test('a table without outer pipes is a table', () => {
  assert.deepEqual(kinds('Owners:\n\nWorker | Owns\n--- | ---\nHeader | width\n\nDone.'), [
    ['text', 'Owners:'],
    ['table', 'Worker | Owns\n--- | ---\nHeader | width'],
    ['text', 'Done.'],
  ])
})

test('a worker named in a message is never a row of its own: it stays in the text, where it is an inline reference', () => {
  for (const text of [
    'Ask [Wire the API](dorks-worker:w2) about it.',
    'Here they are:\n[Add the invoices table](dorks-worker:w-1)\n[Wire the API](dorks-worker:w_2)\nMore soon.',
    '[Wire the API](dorks-worker:w2)',
  ])
    assert.deepEqual(kinds(text), [['text', text]])
})

test('a link card in the same sentence as a worker still gets its card under the bubble', () => {
  assert.deepEqual(kinds(`[Wire the API](dorks-worker:w2) opened ${'[Fix login](https://github.com/o/r/pull/12 "dorks-link")'}.`), [
    ['text', '[Wire the API](dorks-worker:w2) opened [Fix login](https://github.com/o/r/pull/12).'],
    ['link', '[Fix login](https://github.com/o/r/pull/12 "dorks-link")'],
  ])
})

const PR = '[Fix login](https://github.com/o/r/pull/12 "dorks-link")'

test('a link card on its own line is its own row, between the bubbles around it', () => {
  assert.deepEqual(kinds(`The fix is up.\n\n${PR}\n\nCI is running.`), [
    ['text', 'The fix is up.'],
    ['link', PR],
    ['text', 'CI is running.'],
  ])
  assert.deepEqual(kinds(`The fix is up:\n${PR}\nCI is running.`), [
    ['text', 'The fix is up:'],
    ['link', PR],
    ['text', 'CI is running.'],
  ])
})

test('a message that is only a link card is just the card', () => {
  assert.deepEqual(kinds(PR), [['link', PR]])
  assert.deepEqual(kinds(`- ${PR}`), [['link', PR]])
})

test('a link card inside a sentence leaves a plain link in the bubble and its card under it', () => {
  assert.deepEqual(kinds(`I opened ${PR} for it.\nMore soon.`), [
    ['text', 'I opened [Fix login](https://github.com/o/r/pull/12) for it.'],
    ['link', PR],
    ['text', 'More soon.'],
  ])
})

test('a plain link, a bare URL and a link card written as code stay text', () => {
  for (const text of ['See [the PR](https://github.com/o/r/pull/12).', 'See https://github.com/o/r/pull/12', `Write \`${PR}\` to share it.`]) assert.deepEqual(kinds(text), [['text', text]])
})

test('images in a row are one row; a single image, or one with words between, stays its own', () => {
  const rows = (text: string) => groupImages(messageRows(text)).map((r) => [r.kind, r.text])
  assert.deepEqual(rows('Here:\n\n![a](/a.png)\n\n![b](/b.png) ![c](/c.png)\n\nDone.'), [
    ['text', 'Here:'],
    ['images', '![a](/a.png)\n![b](/b.png)\n![c](/c.png)'],
    ['text', 'Done.'],
  ])
  assert.deepEqual(rows('![a](/a.png)\n\nThen:\n\n![b](/b.png)'), [
    ['image', '![a](/a.png)'],
    ['text', 'Then:'],
    ['image', '![b](/b.png)'],
  ])
})

test('images sent together share one line at one height when it stays readable, and wrap when it would not', () => {
  // A wide banner and a square on a phone: one line, 8px gap, both 80px tall.
  assert.deepEqual(albumLines([4, 1], 408, { max: 240, min: 64 }), [{ items: [0, 1], height: 80 }])
  // A short line never grows past max.
  assert.deepEqual(albumLines([1, 1], 1000, { max: 144, min: 64 }), [{ items: [0, 1], height: 144 }])
  // Five screenshots in a narrow column wrap rather than shrink under min.
  const lines = albumLines([1.6, 0.46, 1, 3.2, 1.6], 340, { max: 240, min: 64 })
  assert.deepEqual(
    lines.map((l) => l.items),
    [
      [0, 1, 2],
      [3, 4],
    ],
  )
  assert.ok(lines.every((l) => l.height >= 60 && l.height <= 240))
  // A wide column: the fifth wraps alone, no taller than the four above it.
  const wide = albumLines([1.6, 0.46, 1, 3.2, 1.6], 616, { max: 240, min: 80 })
  assert.deepEqual(
    wide.map((l) => l.items),
    [[0, 1, 2, 3], [4]],
  )
  assert.equal(wide[1]!.height, wide[0]!.height)
})
