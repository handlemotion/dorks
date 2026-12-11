import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { messageRows } from './ChatBlock'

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

test('a worker attachment on its own line is its own row, as its card; one inside a sentence stays in the bubble', () => {
  assert.deepEqual(kinds('Here they are:\n\n[Add the invoices table](dorks-worker:w-1)\n[Wire the API](dorks-worker:w_2)\nMore soon.'), [
    ['text', 'Here they are:'],
    ['worker', '[Add the invoices table](dorks-worker:w-1)'],
    ['worker', '[Wire the API](dorks-worker:w_2)'],
    ['text', 'More soon.'],
  ])
  assert.deepEqual(kinds('Ask [Wire the API](dorks-worker:w2) about it.'), [['text', 'Ask [Wire the API](dorks-worker:w2) about it.']])
})
