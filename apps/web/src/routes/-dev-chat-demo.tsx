import { useEffect, useMemo, useState } from 'react'
import { useSearch } from '@tanstack/react-router'
import { ARTIFACT_TOOL, CARD_TOOL, claudeModelChoices, draftChangesOf, foldHistory, setupNeededText, type Block, type ClientEvent } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { FrameLayout } from '../components/AppFrame'
import { AppSidebarView } from '../components/AppSidebar'
import { AgentStatus, DorkTyping } from '../components/AgentStatus'
import { ChatMessages, PeerKinds, SendControls } from '../components/ChatBlock'
import { LocalAccessProvider } from '../components/LocalRequest'
import { createClient } from '@dorks/client'
import { DorksProvider } from '@dorks/client/react'
import { ChatToc } from '../components/ChatToc'
import { DorkHeader } from '../components/DorkHeader'
import { LinkChip, SentryMark } from '../components/ChatHeaderMeta'
import { ComposerSlot } from '../components/FloatingComposer'
import type { DorkView } from '../components/SessionChat'
import { threadEdges, TopFade } from '../components/TopFade'
import { ChatDetails, requestSimulator } from '../components/ChatDetails'
import { requestPreview, ShownPreviews } from '../components/PreviewCard'
import { ChatSplit, ShowDetailsButton, useDetailsOpen, useWide } from '../components/chat-details/layout'
import type { ChatDetailsData } from '../components/chat-details/types'
import type { WorkspaceSource } from '../components/chat-details/Files'
import type { PullRequestPanelData } from '../components/PullRequestPanel'
import type { PullRequestView, WorkspaceTree } from '@dorks/client'
import { requestAgent } from '../components/chat-details/AgentThread'
import { currentStep, latestTasks, progressStore, progressTurns, subagents } from '../lib/progress'
import { Composer, type AgentProvider, type ModelPicker } from '../components/ChatComposer'
import type { Mentions } from '../components/ComposerMenu'
import { prTarget } from '../lib/mentionTokens'
import { PageHeader } from '../components/PageHeader'
import { withReply, type Reply } from '../lib/reply'
import { composerPlaceholder, screenChrome } from '../lib/screenKind'
import { DictationHostProvider, type DictationHost } from '../lib/dictation/host'
import { DictationFailed } from '../lib/dictation/session'
import demoChatShot from '../assets/demo-chat.png'
import demoChatNarrowShot from '../assets/demo-chat-narrow.png'

/** Static usage for the composer's usage menu, so the demo needs no live client. */

const demoBlocks: Block[] = [
  // An answer with no work before it: no "Worked for" line, so its short/full switch sits in its hover toolbar.
  { kind: 'user', id: 'u0', text: 'Why do queued messages get lost after a wake?', at: Date.now() - 40 * 60_000 },
  {
    kind: 'assistant',
    id: 'aq0',
    final: true,
    condensed: 'The box resumes before the bridge finishes its handshake, so messages flushed in that gap are dropped.',
    text: 'The box resumes before the bridge finishes its handshake. The reconnect flushes the queue right after the resume, so any message that leaves in that gap reaches a bridge that is not listening yet and is dropped.\n\n- The resume and the handshake race; on a warm box the handshake usually wins, on a cold one it loses.\n- Nothing retries a flushed message, so the loss is silent.\n\nWaiting for the handshake before the flush would close the gap.',
    streaming: false,
    at: Date.now() - 39.5 * 60_000,
  },
  {
    kind: 'turn',
    id: 'tn0',
    outcome: 'done',
    finalId: 'aq0',
    durationMs: 6_000,
    at: Date.now() - 39.5 * 60_000,
    usage: { input: 3_200, output: 900, cacheRead: 41_000, cacheWrite: 6_400, costUsd: 0.09 },
  },
  {
    kind: 'user',
    id: 'u1',
    text: `Fix the flaky bridge reconnect after the box wakes. Check the current tests too.\n\n![Reconnect error in the app](${demoChatShot})`,
    at: Date.now() - 36 * 60_000,
  },
  { kind: 'assistant', id: 'a0', text: 'Looking for where the bridge resumes after a wake.', streaming: false, at: Date.now() - 32 * 60_000 },
  {
    kind: 'tool',
    id: 't1',
    name: 'Bash',
    summary: "rg -n 'wake|reconnect' infra/bridge/src",
    input: { command: "rg -n 'wake|reconnect' infra/bridge/src" },
    status: 'ok',
    preview: 'infra/bridge/src/claude.ts:223: resume box\ninfra/bridge/src/claude.ts:228: reconnect bridge',
  },
  { kind: 'tool', id: 't2', name: 'Bash', summary: 'pnpm --filter @dorks/bridge test', status: 'error', preview: 'FAIL reconnect restores queued messages\nError: timed out waiting for bridge' },
  {
    kind: 'assistant',
    id: 'a0b',
    text: `The reconnect test times out. The queue flushes before the handshake, so I’ll wait for it.\n\n![The timeout](${demoChatShot})`,
    streaming: false,
    at: Date.now() - 28 * 60_000,
  },
  {
    kind: 'tool',
    id: 't2p',
    name: 'TodoWrite',
    summary: 'Plan the reconnect fix',
    status: 'ok',
    input: {
      todos: [
        { content: 'Find where the bridge resumes after a wake', status: 'completed' },
        { content: 'Reproduce the reconnect test timeout', status: 'completed' },
        { content: 'Wait for the handshake before flushing the queue', status: 'completed' },
        { content: 'Add a regression test for messages sent while waking', status: 'in_progress' },
        { content: 'Check the dispatch order after reconnect', status: 'pending' },
      ],
    },
  },
  { kind: 'tool', id: 't2a', name: 'Read', summary: 'infra/bridge/src/reconnect.ts', status: 'ok' },
  {
    kind: 'tool',
    id: 't2b',
    name: 'Edit',
    summary: 'infra/bridge/src/reconnect.ts',
    status: 'ok',
    input: {
      file_path: 'infra/bridge/src/reconnect.ts',
      old_string: 'export async function reconnect(bridge: Bridge) {\n  await box.resume()\n  queue.flush()\n}\n',
      new_string:
        'export async function reconnect(bridge: Bridge) {\n  await box.resume()\n  // Queued messages wait for the handshake, or they land in the gap.\n  await bridge.ready()\n  queue.flush()\n}\n',
    },
    preview: 'The file infra/bridge/src/reconnect.ts has been updated.',
  },
  { kind: 'tool', id: 't2c', name: 'Bash', summary: 'pnpm --filter @dorks/bridge test', status: 'ok', preview: 'PASS reconnect restores queued messages' },
  {
    kind: 'assistant',
    id: 'a1',
    final: true,
    condensed: 'The reconnect now waits for the bridge handshake before it flushes the queue, and the bridge tests pass.',
    text:
      'The box resumed before the bridge was ready, so queued messages could arrive during that gap. The reconnect now waits for the bridge handshake before it flushes the queue, and the bridge tests pass.\n\n![Before the fix](' +
      demoChatNarrowShot +
      ')\n\n![After the fix](' +
      demoChatNarrowShot +
      ')\n\n- Wait for the bridge handshake before flushing\n- Back off between attempts, up to 30s\n\n```ts\nexport async function reconnect(bridge: Bridge) {\n  await box.resume()\n  await bridge.ready()\n  await queue.flush()\n}\n```',
    streaming: false,
    at: Date.now() - 24 * 60_000,
  },
  {
    kind: 'turn',
    id: 'tn1',
    outcome: 'done',
    finalId: 'a1',
    durationMs: 134_000,
    at: Date.now() - 24 * 60_000,
    usage: { input: 18_400, output: 7_300, cacheRead: 412_000, cacheWrite: 38_000, costUsd: 0.62 },
  },
  // A PR event woke the agent after its answer: a second turn in the same group, interrupted before its final answer.
  {
    kind: 'notice',
    id: 'n1',
    level: 'info',
    text: 'PR merged: https://github.com/acme/demo/pull/142',
    hook: { type: 'pr_merged', url: 'https://github.com/acme/demo/pull/142', number: 142 },
    at: Date.now() - 22 * 60_000,
  },
  { kind: 'tool', id: 't2d', name: 'Bash', summary: 'gh pr view 142', status: 'ok', at: Date.now() - 22 * 60_000 },
  {
    kind: 'assistant',
    id: 'a1b',
    text: 'PR #142 is merged. I’ll check the live site once the deploy reaches production.',
    streaming: false,
    at: Date.now() - 21.9 * 60_000,
  },
  { kind: 'tool', id: 't2e', name: 'Bash', summary: 'gh run list --branch main', status: 'ok', at: Date.now() - 21.8 * 60_000 },
  { kind: 'turn', id: 'tn2', outcome: 'stopped', durationMs: 12_000, at: Date.now() - 21.8 * 60_000 },
  { kind: 'user', id: 'u2', text: 'Please cover the reconnect race with a test before changing the handler.', at: Date.now() - 20 * 60_000 },
  {
    kind: 'tool',
    id: 'tc1',
    name: 'TaskCreate',
    summary: 'Write the wake race test',
    status: 'ok',
    input: { subject: 'Write the wake race test', description: '' },
    preview: 'Task #1 created successfully: Write the wake race test',
  },
  {
    kind: 'tool',
    id: 'tc2',
    name: 'TaskCreate',
    summary: 'Run it against the old handler',
    status: 'ok',
    input: { subject: 'Run it against the old handler', description: '' },
    preview: 'Task #2 created successfully: Run it against the old handler',
  },
  {
    kind: 'tool',
    id: 'tc3',
    name: 'TaskCreate',
    summary: 'Check the dispatch order',
    status: 'ok',
    input: { subject: 'Check the dispatch order', description: '' },
    preview: 'Task #3 created successfully: Check the dispatch order',
  },
  { kind: 'tool', id: 'tu1', name: 'TaskUpdate', summary: '1', status: 'ok', input: { taskId: '1', status: 'in_progress' }, preview: 'Updated task #1 status' },
  { kind: 'tool', id: 'tw1', name: 'Write', summary: 'infra/bridge/test/wake.test.ts', status: 'ok' },
  { kind: 'tool', id: 'tu2', name: 'TaskUpdate', summary: '1', status: 'ok', input: { taskId: '1', status: 'completed' }, preview: 'Updated task #1 status' },
  { kind: 'tool', id: 'tu3', name: 'TaskUpdate', summary: '2', status: 'ok', input: { taskId: '2', status: 'in_progress' }, preview: 'Updated task #2 status' },
  { kind: 'assistant', id: 'ab1', text: 'The bridge tests need Node 24 on the machine. I’ll try it in a fresh machine first.', streaming: false, at: Date.now() - 20 * 60_000 },
  { kind: 'tool', id: 'ps1', name: 'mcp__dorks__preview_show', summary: '5173', status: 'ok', input: { port: 5173, title: 'Web app' }, preview: 'Showing Web app.' },
  { kind: 'tool', id: 'mr1', name: 'mcp__dorks__machine_run', summary: 'trial', status: 'ok', input: { kind: 'trial' }, preview: 'Started a trial run (run-1).' },
  { kind: 'tool', id: 'ms1', name: 'mcp__dorks__machine_submit', summary: '', status: 'ok', preview: 'Submitted.' },
  {
    kind: 'build',
    id: 'b1',
    draftId: 'd1',
    buildId: 'b1',
    buildName: 'acme demo',
    note: 'Node 24 and pnpm for the bridge, a warm typecheck, and the web app as a preview service.',
    approved: true,
    at: Date.now() - 17 * 60_000,
    run: {
      id: 'run-2',
      buildId: 'b1',
      buildName: 'acme demo',
      kind: 'image',
      status: 'running',
      step: 'setup',
      error: null,
      createdAt: Date.now() - 4 * 60_000,
      startedAt: Date.now() - 4 * 60_000,
      finishedAt: null,
    },
    changes: draftChangesOf(
      {
        machineType: 'default',
        setupScript: 'set -e\ncurl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -\nsudo apt-get install -y nodejs\ncorepack enable\ncd ~/work/acme/demo\npnpm install\npnpm typecheck\n',
        repos: [],
        services: [],
      },
      {
        machineType: 'large',
        setupScript:
          'set -e\ncurl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -\nsudo apt-get install -y nodejs\ncorepack enable\ncurl -Ls https://cli.doppler.com/install.sh | sudo sh\ncd ~/work/acme/demo\npnpm install --frozen-lockfile\npnpm rebuild better-sqlite3\ncp apps/dashboard/.env.example apps/dashboard/.env\npnpm db:migrate:local\npnpm typecheck\n',
        repos: [{ repo: 'acme/demo' }],
        services: [{ name: 'web', command: 'pnpm dev', port: 5173, preview: true }],
      },
      [{ name: 'DOPPLER_TOKEN', secret: true, buildTime: false, why: 'the API worker' }],
      [],
    ),
  },
  {
    kind: 'tool',
    id: 't3',
    name: 'Bash',
    summary: 'pnpm --filter @dorks/bridge test',
    status: 'running',
    input: { command: 'pnpm --filter @dorks/bridge test', description: 'Running the bridge tests' },
  },
  // A message sent while the agent worked: it closes the group above it, and the turn goes on under it.
  { kind: 'user', id: 'u3', text: 'Also check the dispatch order after a reconnect.', at: Date.now() - 10 * 60_000 },
  {
    kind: 'assistant',
    id: 'a2a',
    final: true,
    text: 'Got it: checked the dispatch order after reconnect and opened #926 with the regression test.',
    streaming: false,
    at: Date.now() - 9.5 * 60_000,
  },
  { kind: 'turn', id: 'tn-a2a', outcome: 'done', finalId: 'a2a', durationMs: 28_000, at: Date.now() - 9.5 * 60_000 },
  // What a merged PR set off (docs/shipping.md): arrives after the merge and carries into the wake-up turn so it sits after that turn's toolbar.
  {
    kind: 'ship',
    id: 'ship-926',
    at: Date.now() - 9 * 60_000,
    ship: {
      id: 926,
      repo: 'acme/demo',
      number: 926,
      url: 'https://github.com/acme/demo/pull/926',
      title: 'Wait for the bridge handshake before flushing the queue',
      baseRef: 'main',
      sha: 'abcdef1234567890',
      status: 'watching',
      startedAt: Date.now() - 9 * 60_000,
      stages: [
        { id: 'ci', kind: 'workflow', name: 'CI', state: 'passed', startedAt: Date.now() - 9 * 60_000, endedAt: Date.now() - 6 * 60_000 },
        { id: 'dep:production', kind: 'deployment', name: 'Deploy to production', state: 'running', startedAt: Date.now() - 6 * 60_000 },
      ],
    },
  },
  // Automated wake-up: right-aligned hollow bubble splitting the follow-up turn cleanly from the previous final answer.
  {
    kind: 'notice',
    id: 'wake-926',
    level: 'info',
    text: '## acme/demo#926: Wait for the bridge handshake before flushing the queue\n- closed: Merged into main',
    hook: {
      type: 'notify',
      kinds: ['closed'],
      prs: [{ repo: 'acme/demo', number: 926 }],
      text: '## acme/demo#926: Wait for the bridge handshake before flushing the queue\n- closed: Merged into main',
    },
    at: Date.now() - 9 * 60_000,
  },
  { kind: 'tool', id: 't-ship-1', name: 'Bash', summary: 'gh run list --branch main --limit 3', status: 'ok', at: Date.now() - 8.9 * 60_000 },
  {
    kind: 'assistant',
    id: 'a2b',
    final: true,
    text: '#926 merged and kicked off the production deploy; CI passed and the deployment is running now.',
    streaming: false,
    at: Date.now() - 8.8 * 60_000,
  },
  { kind: 'turn', id: 'tn-a2b', outcome: 'done', finalId: 'a2b', durationMs: 12_000, at: Date.now() - 8.8 * 60_000 },
  // Two messages and an automated wake-up with nothing between them: one group on the right.
  { kind: 'user', id: 'ug1', text: 'Watch the deploy', at: Date.now() - 8.7 * 60_000 },
  { kind: 'user', id: 'ug2', text: 'Merge the small retry PR too, the new one builds on it', at: Date.now() - 8.7 * 60_000 },
  {
    kind: 'notice',
    id: 'wake-71',
    level: 'info',
    text: '## acme/demo#71: Retry the bridge\n- closed: PR #71 was merged.',
    hook: { type: 'notify', kinds: ['closed'], prs: [{ repo: 'acme/demo', number: 71 }], text: '## acme/demo#71: Retry the bridge\n- closed: PR #71 was merged.' },
    at: Date.now() - 8.7 * 60_000,
  },
  { kind: 'tool', id: 'ag-t', name: 'Bash', summary: 'gh pr view 71', status: 'ok', at: Date.now() - 8.7 * 60_000 },
  { kind: 'assistant', id: 'ag-0', final: true, text: 'Both are in. Checking the deploy next.', streaming: false, at: Date.now() - 8.65 * 60_000 },
  { kind: 'turn', id: 'tn-ag0', outcome: 'done', finalId: 'ag-0', durationMs: 3_000, at: Date.now() - 8.65 * 60_000 },
  { kind: 'assistant', id: 'ag-a', final: true, text: 'The deploy is live and #71 is merged.', streaming: false, at: Date.now() - 8.6 * 60_000 },
  { kind: 'turn', id: 'tn-ag', outcome: 'done', finalId: 'ag-a', durationMs: 6_000, at: Date.now() - 8.6 * 60_000 },
  // Another thread's note (docs/crew.md): a message from it on the left, like a teammate's.
  {
    kind: 'crew',
    id: 'cn1',
    direction: 'in',
    peer: { id: 'demo-api', title: 'api' },
    note: true,
    text: 'Heads up: /invoices pages by cursor since #77. Offset paging goes away Friday.',
    at: Date.now() - 9.2 * 60_000,
  },
  { kind: 'assistant', id: 'acn1', text: 'Thanks. Search pages by cursor now too, so nothing here depends on offsets.', streaming: false, at: Date.now() - 9 * 60_000 },
  // A message the dork that started this worker sent it (docs/crew.md): the dork's grey bubble, with its face beside it.
  { kind: 'user', id: 'uf1', from: { id: 'dewey', title: 'Dewey' }, text: 'When the bridge tests pass, open the PR and merge it once CI is green.', at: Date.now() - 8.8 * 60_000 },
  // A message of only an image, sent while the agent worked: Progress heads the work after it "Image".
  {
    kind: 'user',
    id: 'u4',
    text: '![face.png](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMjAiIGhlaWdodD0iMjAwIj48cmVjdCB3aWR0aD0iMzIwIiBoZWlnaHQ9IjIwMCIgcng9IjE2IiBmaWxsPSIjZWVmMGY0Ii8+PGNpcmNsZSBjeD0iMTYwIiBjeT0iMTAwIiByPSI1NiIgZmlsbD0iIzdhM2NmZiIvPjxjaXJjbGUgY3g9IjE0MCIgY3k9IjkyIiByPSI3IiBmaWxsPSIjZmZmIi8+PGNpcmNsZSBjeD0iMTgwIiBjeT0iOTIiIHI9IjciIGZpbGw9IiNmZmYiLz48cGF0aCBkPSJNMTM4IDExNiBRMTYwIDEzNCAxODIgMTE2IiBzdHJva2U9IiNmZmYiIHN0cm9rZS13aWR0aD0iNiIgZmlsbD0ibm9uZSIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+PC9zdmc+)',
    at: Date.now() - 8.5 * 60_000,
  },
  // Subagents: one done, two running (one in the background, each with a call of its own running).
  {
    kind: 'tool',
    id: 'ag1',
    name: 'Agent',
    summary: 'Find every wake path',
    status: 'ok',
    input: { description: 'Find every wake path', subagent_type: 'Explore', prompt: 'List every code path that wakes a sleeping box.' },
    preview: 'Three paths wake a box: a message, a PR event and the owner opening the chat.',
    at: Date.now() - 9 * 60_000,
  },
  {
    kind: 'tool',
    id: 'ag2',
    name: 'Agent',
    summary: 'Review the reconnect handler',
    status: 'running',
    input: { description: 'Review the reconnect handler', prompt: 'Review infra/bridge/src/reconnect.ts for races.' },
    at: Date.now() - 4 * 60_000,
  },
  { kind: 'tool', id: 'ag2c1', name: 'Read', summary: 'infra/bridge/src/reconnect.ts', status: 'running', input: { file_path: 'infra/bridge/src/reconnect.ts' }, parentId: 'ag2' },
  {
    kind: 'tool',
    id: 'ag3',
    name: 'Agent',
    summary: 'Run the e2e against the sim',
    status: 'ok',
    input: { description: 'Run the e2e against the sim', run_in_background: true, prompt: 'Run pnpm e2e and report failures.' },
    preview: 'Async agent launched successfully.',
    at: Date.now() - 2 * 60_000,
  },
  {
    kind: 'tool',
    id: 'ag3c1',
    name: 'Bash',
    summary: 'pnpm e2e',
    status: 'running',
    input: { command: 'pnpm e2e', description: 'Running the server e2e' },
    parentId: 'ag3',
  },
  {
    kind: 'assistant',
    id: 'a2',
    text: `I added a regression test for a message arriving while the box is waking. I’m checking the dispatch order now.\n\n![Queued before the handshake](${demoChatNarrowShot})\n\n![Delivered after it](${demoChatNarrowShot})`,
    streaming: true,
    at: Date.now() - 16 * 60_000,
  },
]

const chats = [
  {
    id: 'preview',
    title: 'Fix flaky bridge reconnect after wake',
    repo: 'acme/demo',
    location: 'cloud' as const,
    working: true,
    state: 'working' as const,
    prs: [{ number: 142, state: 'open' as const }],
  },
  {
    id: 'two',
    title: 'Add dark mode toggle',
    repo: 'acme/web',
    location: 'local' as const,
    working: false,
    state: 'idle' as const,
    prs: [
      { number: 136, url: 'https://github.com/acme/web/pull/136', title: 'Theme tokens for dark surfaces', state: 'merged' as const },
      { number: 137, url: 'https://github.com/acme/web/pull/137', title: 'Dark mode toggle in settings', state: 'closed' as const },
      { number: 138, url: 'https://github.com/acme/web/pull/138', title: 'Dark mode toggle, take two', state: 'open' as const },
    ],
  },
  {
    id: 'three',
    title: 'Upgrade to Node 24',
    repo: 'vercel/next.js',
    location: 'cloud' as const,
    working: false,
    state: 'sleeping' as const,
    prs: [
      {
        number: 227,
        url: 'https://github.com/vercel/next.js/pull/227',
        title: 'Upgrade to Node 24',
        state: 'merged' as const,
        ship: {
          status: 'watching' as const,
          stages: [
            { name: 'CI', state: 'passed' as const },
            { name: 'Release', state: 'passed' as const },
            { name: 'Desktop', state: 'running' as const },
          ],
        },
      },
    ],
  },
  {
    id: 'four',
    title: 'Document the bridge protocol',
    repo: 'acme/demo',
    location: 'mac' as const,
    working: true,
    state: 'working' as const,
    attention: true,
    prs: [{ number: 101, state: 'closed' as const }],
  },
]

/** The dorks of the `look=messages` demo: named, each with its own face. The open one is Dewey (id `preview`, what `?dork=` selects). */
const dorkChats = [
  { id: 'preview', title: 'Dewey', faceSeed: 'dewey', working: true, state: 'working' as const, mode: 'nerd' as const, preview: 'Both workflows run on Node 24 now.', at: Date.now() - 9 * 60_000 },
  { id: 'hobbs', title: 'Hobbs', faceSeed: 'hobbs', working: false, state: 'idle' as const, mode: 'nerd' as const, preview: 'The release notes are drafted.', at: Date.now() - 3 * 3_600_000 },
  {
    id: 'marlowe',
    title: 'Marlowe',
    faceSeed: 'marlowe',
    working: false,
    state: 'sleeping' as const,
    mode: 'nerd' as const,
    preview: 'Nothing is failing on the site build.',
    at: Date.now() - 26 * 3_600_000,
  },
  { id: 'api', title: 'api', faceSeed: 'api-dork', working: false, state: 'idle' as const, mode: 'nerd' as const, preview: 'Invoices service is on Node 22.', at: Date.now() - 50 * 3_600_000 },
]

/** Who the demo's other sessions are, which a client would know (ChatBlock's PeerKinds): Dewey and api are dorks, the rest workers. */
const DEMO_PEERS = { dewey: 'dork', 'api-dork': 'dork', 'demo-api': 'dork', 'demo-worker': 'worker', 'demo-e2e': 'worker', 'demo-pages': 'worker' } as const

/** The open dork as the thread's header reads it. */
const DEWEY = { id: 'preview', title: 'Dewey', faceSeed: 'dewey', mode: 'nerd', state: 'working' } as unknown as DorkView

/** Who the demo composer's `@` menu offers, two dorks and Dewey's crew, and the pull requests its `#` menu does. */
const demoMentions: Mentions = {
  people: [
    { id: 'demo-dove', title: 'Dove', kind: 'dork', seed: 'dove' },
    { id: 'preview', title: 'Dewey', kind: 'dork', seed: 'dewey' },
    { id: 'demo-fix-login', title: 'Fix login', kind: 'worker', seed: 'fix-login', detail: 'web' },
    { id: 'demo-invoices', title: 'Invoice export', kind: 'worker', seed: 'invoices', detail: 'api' },
    { id: 'demo-flaky', title: 'Flaky e2e', kind: 'worker', seed: 'flaky', detail: 'web' },
  ],
  prs: [
    prTarget('acme/demo', 142, { state: 'open', name: 'Fix flaky bridge reconnect after wake' }),
    prTarget('acme/demo', 143, { state: 'open', name: 'Retry the socket with backoff' }),
    prTarget('acme/demo', 57, { state: 'merged', name: 'Document the bridge protocol' }),
  ],
  home: 'acme/demo',
}

/** The sidebar's rows: a dork's thread (Dewey) beside other dorks, a worker's page beside other workers. */
function sidebarChats(messages: boolean, stopped: boolean) {
  const rows = messages ? dorkChats : chats
  return rows.map((c) => (c.id === 'preview' ? { ...c, working: !stopped, state: stopped ? ('idle' as const) : ('working' as const) } : c))
}

/** A dork's thread has its centred name header and nothing else; a worker's page has its title and a button for its details. */
function DemoHeader({ messages, stopped, showNew, detailsOpen, onShowDetails }: { messages: boolean; stopped: boolean; showNew: boolean; detailsOpen: boolean; onShowDetails: () => void }) {
  if (messages) return <DorkHeader dork={{ ...DEWEY, state: stopped ? 'idle' : 'working' }} />
  return (
    <PageHeader
      title={showNew ? 'New worker' : 'Fix flaky bridge reconnect after wake'}
      actions={
        <>
          {!showNew && <LinkChip url="https://acme.sentry.io/issues/4518/" label="4518" title="Sentry issue 4518" icon={<SentryMark />} />}
          {!detailsOpen && !showNew && <ShowDetailsButton onClick={onShowDetails} />}
        </>
      }
    />
  )
}

/** Sample `git diff` output for the Changes tab. */
const RECONNECT_PATCH = `diff --git a/infra/bridge/src/reconnect.ts b/infra/bridge/src/reconnect.ts
--- a/infra/bridge/src/reconnect.ts
+++ b/infra/bridge/src/reconnect.ts
@@ -12,14 +12,21 @@ export function createReconnector(socket: BridgeSocket, queue: Queue) {
   let attempt = 0
   let timer: ReturnType<typeof setTimeout> | undefined
 
-  socket.on('close', () => {
-    timer = setTimeout(connect, 1000)
-  })
+  socket.on('close', () => schedule())
+
+  function schedule() {
+    clearTimeout(timer)
+    const delay = Math.min(30_000, 500 * 2 ** attempt++)
+    timer = setTimeout(connect, delay)
+  }
 
   async function connect() {
     await socket.open()
-    queue.flush()
+    // Flushing before the handshake raced the server's session check after a wake.
+    await socket.ready()
+    attempt = 0
+    await queue.flush()
   }
 
   return { connect, stop: () => clearTimeout(timer) }
 }
`

const DOCS_PATCH = `diff --git a/docs/architecture.md b/docs/architecture.md
--- a/docs/architecture.md
+++ b/docs/architecture.md
@@ -41,6 +41,9 @@ The bridge keeps one socket per sandbox.
 
 ## Reconnects
 
-The bridge reconnects after one second.
+The bridge reconnects with a backoff (0.5s, doubling, at most 30s). After it
+reconnects it waits for the server's handshake before flushing the queue, so
+messages sent while the sandbox slept are delivered once.
+See \`infra/bridge/src/reconnect.ts\`.
 
 ## Sleep
`

const DEMO_SCREEN = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;background:#3a6ea5;position:relative;overflow:hidden">
<div style="position:absolute;inset:8% 12% 14% 10%;background:#fff;border-radius:8px;overflow:hidden"><div style="height:36px;background:#f2f2f2;display:flex;align-items:center;padding:0 12px;font:13px system-ui">localhost:3000</div>
<div style="padding:32px;font:15px system-ui">The agent's Chrome, on its own desktop.</div></div></body>`

const details: ChatDetailsData = {
  simulator: {
    kind: 'demo',
    deviceName: 'iPhone 18 Pro',
    runtime: 'iOS 27.0',
  },
  computer: {
    awake: true,
    working: true,
    used: true,
    fetchUrl: async () => `data:text/html;charset=utf-8,${encodeURIComponent(DEMO_SCREEN)}`,
    interrupt: async () => {},
  },
  pr: { url: 'https://github.com/acme/demo/pull/142', number: 142 },
  subscriptions: [
    {
      repo: 'acme/demo',
      number: 142,
      url: 'https://github.com/acme/demo/pull/142',
      title: 'Fix flaky bridge reconnect after wake',
      source: 'auto',
      status: 'active',
      ci: 'passing',
      review: 'approved',
      mergeable: true,
      ciFixAttempts: 0,
      state: 'open',
    },
    {
      repo: 'acme/demo',
      number: 143,
      url: 'https://github.com/acme/demo/pull/143',
      title: 'Show the reconnect state in the status bar',
      source: 'auto',
      status: 'active',
      ci: 'pending',
      review: 'none',
      mergeable: true,
      ciFixAttempts: 0,
      state: 'open',
      headRef: 'dorks/reconnect-status',
      baseRef: 'dorks/bridge-reconnect',
    },
    {
      repo: 'acme/demo',
      number: 144,
      url: 'https://github.com/acme/demo/pull/144',
      title: 'Retry queued frames once the socket is back',
      source: 'auto',
      status: 'active',
      ci: 'pending',
      review: 'none',
      mergeable: true,
      ciFixAttempts: 0,
      state: 'open',
      headRef: 'dorks/retry-frames',
      baseRef: 'dorks/reconnect-status',
    },
    {
      repo: 'acme/bridge',
      number: 57,
      url: 'https://github.com/acme/bridge/pull/57',
      title: 'Expose the handshake state to clients',
      source: 'agent',
      status: 'ended',
      ci: 'passing',
      review: 'approved',
      mergeable: null,
      ciFixAttempts: 0,
      state: 'merged',
    },
  ],
  previews: [
    {
      name: 'Web app',
      url: 'http://localhost:5173',
      port: 5173,
      favicon: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#111"/><text x="8" y="11.5" font-family="system-ui" font-size="10" font-weight="500" fill="white" text-anchor="middle">A</text></svg>')}`,
      html: `<!doctype html><html><body style="margin:0;font:14px system-ui;color:#111">
<header style="display:flex;gap:16px;align-items:center;padding:16px 24px;border-bottom:1px solid #eee"><strong style="font-weight:500">Acme</strong><a href="#" style="color:#666">Docs</a><a href="#" style="color:#666">Pricing</a><button style="margin-left:auto;padding:6px 12px;border:0;border-radius:6px;background:#111;color:#fff">Sign in</button></header>
<main style="padding:40px 24px;max-width:520px"><h1 style="font-size:24px;font-weight:500;margin:0 0 8px">Bridge status</h1><p style="color:#666;margin:0 0 24px">Reconnects after wake: 3 today, all recovered.</p>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><div style="padding:16px;border-radius:6px;background:#f4f4f5">Queued<br><span style="font-size:20px">0</span></div><div style="padding:16px;border-radius:6px;background:#f4f4f5">Latency<br><span style="font-size:20px">42 ms</span></div></div></main></body></html>`,
    },
    {
      name: 'Docs',
      url: 'http://localhost:4321',
      favicon: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#3b6be8"/><text x="8" y="11.5" font-family="system-ui" font-size="10" font-weight="500" fill="white" text-anchor="middle">D</text></svg>')}`,
    },
    {
      name: 'Storybook',
      url: 'http://localhost:6006',
      favicon: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#ff4785"/><text x="8" y="11.5" font-family="system-ui" font-size="10" font-weight="500" fill="white" text-anchor="middle">S</text></svg>')}`,
    },
  ],
  changes: [
    { path: 'infra/bridge/src/claude.ts', additions: 48, deletions: 12 },
    { path: 'infra/bridge/src/reconnect.ts', additions: 112, deletions: 64, patch: RECONNECT_PATCH },
    { path: 'infra/bridge/test/reconnect.test.ts', additions: 86, deletions: 0 },
    { path: 'apps/server/src/services/dorks.ts', additions: 9, deletions: 3 },
    { path: 'docs/architecture.md', additions: 4, deletions: 1, patch: DOCS_PATCH },
  ],
  artifacts: ['wake-before.png', 'wake-after.png', 'reconnect-timeline.png', 'bridge-states.png', 'queue-flush.png'].map((name) => ({
    id: name,
    name,
    type: 'PNG',
    width: 756,
    height: 576,
    src: demoChatShot,
  })),
}

/** The PRs stacked on the demo's: #143 on its branch, #144 on #143's. */
const DEMO_STACK: Record<string, Pick<PullRequestView, 'number' | 'title' | 'headRef' | 'baseRef' | 'body'>> = {
  'https://github.com/acme/demo/pull/143': {
    number: 143,
    title: 'Show the reconnect state in the status bar',
    headRef: 'dorks/reconnect-status',
    baseRef: 'dorks/bridge-reconnect',
    body: 'Adds a reconnecting badge to the status bar while the bridge waits for its handshake.',
  },
  'https://github.com/acme/demo/pull/144': {
    number: 144,
    title: 'Retry queued frames once the socket is back',
    headRef: 'dorks/retry-frames',
    baseRef: 'dorks/reconnect-status',
    body: 'Frames queued during a reconnect are sent again once the new socket opens.',
  },
}
function useDemoStackPr(url: string): PullRequestPanelData | undefined {
  const pr = DEMO_STACK[url]
  return pr ? { view: { ...DEMO_PR, ...pr, url, state: 'open', mergeableState: 'clean', mergeable: true }, refresh: () => {}, merge: async () => {} } : undefined
}

/** The Files tab's demo: two checkouts held in memory; saves stick until the page reloads. */
const DEMO_FILES: Record<string, Map<string, string>> = {
  'acme/demo': new Map([
    ['README.md', '# demo\n\nThe reconnect demo app.\n'],
    ['package.json', '{\n  "name": "demo",\n  "private": true\n}\n'],
    ['src/bridge/reconnect.ts', 'export async function reconnect(bridge: Bridge) {\n  await box.resume()\n  await bridge.ready()\n  await queue.flush()\n}\n'],
    ['src/bridge/gate.ts', 'export class ReconnectGate {\n  private attempt: Promise<void> | null = null\n}\n'],
    ['src/app.tsx', 'export function App() {\n  return <main>Demo</main>\n}\n'],
  ]),
  'acme/docs': new Map([
    ['README.md', '# docs\n'],
    ['guides/setup.md', '# Setup\n'],
  ]),
}
const DEMO_TREES: Record<string, WorkspaceTree> = Object.fromEntries(
  Object.entries(DEMO_FILES).map(([root, files]) => [
    root,
    {
      root,
      paths: [...files.keys()],
      truncated: false,
      status:
        root === 'acme/demo'
          ? [
              { path: 'src/bridge/gate.ts', status: 'added' as const },
              { path: 'src/bridge/reconnect.ts', status: 'modified' as const },
            ]
          : [],
    },
  ]),
)
const demoSha = (s: string) => String(s.length) + ':' + s.slice(0, 8)
const DEMO_WORKSPACE: WorkspaceSource = {
  useRoots: () => ({
    data: {
      roots: [
        { id: 'acme/demo', name: 'acme/demo', branch: 'dorks/bridge-reconnect', primary: true },
        { id: 'acme/docs', name: 'acme/docs', branch: 'main', primary: false },
      ],
    },
  }),
  useTree: (root) => ({ data: DEMO_TREES[root] }),
  read: async (root, path) => {
    const contents = DEMO_FILES[root]?.get(path) ?? ''
    return { root, path, kind: 'text', contents, sha: demoSha(contents), size: contents.length }
  },
  write: async (root, path, contents) => {
    DEMO_FILES[root]?.set(path, contents)
    return { sha: demoSha(contents) }
  },
  refresh: () => {},
}

/** The demo's pull request: `?pr=dirty|behind|blocked|draft|merged` shows the other merge states. */
const DEMO_PR_STATE = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('pr')
const DEMO_PR: PullRequestView = {
  repo: 'acme/demo',
  number: 142,
  url: 'https://github.com/acme/demo/pull/142',
  title: 'Fix flaky bridge reconnect after wake',
  body: `<!-- claude-projects-attribution -->
## Problem

After the laptop wakes, the bridge sometimes reconnects twice and the second socket drops queued frames. The agent then waits for a reply that never comes.

## Approach

Reconnects go through one \`ReconnectGate\`: a wake starts at most one attempt, backs off with jitter, and flushes the queue only once the new socket is open.

## Testing

- \`pnpm test\` covers the double-wake case
- Slept and woke the desktop app five times; every turn finished`,
  state: DEMO_PR_STATE === 'merged' ? 'merged' : 'open',
  draft: DEMO_PR_STATE === 'draft',
  author: { login: 'handlemotion', avatarUrl: 'https://avatars.githubusercontent.com/handlemotion' },
  headRef: 'dorks/bridge-reconnect',
  baseRef: 'main',
  headSha: 'a'.repeat(40),
  createdAt: Date.now() - 3 * 3600_000,
  mergedAt: DEMO_PR_STATE === 'merged' ? Date.now() - 5 * 60_000 : undefined,
  mergedBy: DEMO_PR_STATE === 'merged' ? { login: 'handlemotion' } : undefined,
  mergeable: DEMO_PR_STATE !== 'dirty',
  mergeableState: (DEMO_PR_STATE === 'dirty' || DEMO_PR_STATE === 'behind' || DEMO_PR_STATE === 'blocked'
    ? DEMO_PR_STATE
    : DEMO_PR_STATE === 'draft'
      ? 'draft'
      : 'clean') as PullRequestView['mergeableState'],
  additions: 259,
  deletions: 80,
  changedFiles: 5,
  checks:
    DEMO_PR_STATE === 'blocked'
      ? {
          total: 4,
          passed: 3,
          failed: 1,
          pending: 0,
          skipped: 0,
          failing: ['e2e'],
          runs: [{ name: 'e2e', outcome: 'fail', summary: '2 tests failed', url: '#' }, ...['check', 'test', 'build'].map((name) => ({ name, outcome: 'pass' as const, url: '#' }))],
        }
      : {
          total: 4,
          passed: 4,
          failed: 0,
          pending: 0,
          skipped: 0,
          failing: [],
          runs: ['build', 'check', 'e2e', 'test'].map((name) => ({ name, outcome: 'pass' as const, summary: name === 'e2e' ? '42 tests passed' : undefined, url: '#' })),
        },
  mergeMethods: ['squash', 'merge', 'rebase'],
  files: [
    { path: 'infra/bridge/src/claude.ts', status: 'modified', additions: 48, deletions: 12 },
    { path: 'infra/bridge/src/reconnect.ts', status: 'modified', additions: 112, deletions: 64, patch: RECONNECT_PATCH },
    { path: 'infra/bridge/test/reconnect.test.ts', status: 'added', additions: 86, deletions: 0 },
    { path: 'apps/server/src/services/dorks.ts', status: 'modified', additions: 9, deletions: 3 },
    { path: 'docs/architecture.md', status: 'modified', additions: 4, deletions: 1, patch: DOCS_PATCH },
  ],
  comments: [
    { id: 'c1', kind: 'comment', author: { login: 'octocat' }, body: 'Does this also cover the case where the wake happens mid-turn?', url: '#', createdAt: Date.now() - 90 * 60_000 },
    {
      id: 'l1',
      kind: 'review_comment',
      author: { login: 'octocat' },
      body: 'Jitter of 0–250ms seems small for a fleet; maybe up to 1s?',
      path: 'infra/bridge/src/reconnect.ts',
      line: 42,
      url: '#',
      createdAt: Date.now() - 80 * 60_000,
    },
    {
      id: 'c2',
      kind: 'comment',
      author: { login: 'handlemotion' },
      body: 'Yes: a wake mid-turn queues the frames and the gate flushes them once. Bumped the jitter to 1s.',
      url: '#',
      createdAt: Date.now() - 40 * 60_000,
    },
    { id: 'r1', kind: 'review', author: { login: 'octocat' }, body: '', reviewState: 'APPROVED', url: '#', createdAt: Date.now() - 20 * 60_000 },
  ],
}

/**
 * A dork's thread (`?look=messages`): a short exchange, a run of bubbles split by `---`, a long message, two of yours in a row, and a
 * reply with a table and a code block, which go out of the bubble as attachments.
 */
const messageBlocks: Block[] = [
  { kind: 'user', id: 'm0', text: 'Can you check why the nightly build keeps failing?', at: Date.now() - 50 * 60_000 },
  {
    kind: 'assistant',
    id: 'ma0',
    text: 'On it.\n\n---\n\nThe nightly job pins Node 22, and the lockfile now needs 24.\n\n---\n\nI will open a PR that bumps it and re-run the job.',
    streaming: false,
    final: true,
    at: Date.now() - 49 * 60_000,
  },
  { kind: 'user', id: 'm1', text: 'Thanks!', at: Date.now() - 48 * 60_000 },
  { kind: 'user', id: 'm2', text: 'Make sure the release workflow gets the same bump, and tell me when the nightly job is green again.', at: Date.now() - 48 * 60_000 + 1000 },
  {
    kind: 'crew',
    id: 'mc0',
    direction: 'in',
    note: false,
    peer: { id: 'demo-worker', title: 'Bump Node in the workflows' },
    text: 'Its turn ended: done\nFinal answer:\nBoth workflows now run on Node 24 and the nightly job passed.',
    at: Date.now() - 21 * 60_000,
  },
  { kind: 'crew', id: 'mc1', direction: 'in', peer: { id: 'api-dork', title: 'api' }, note: true, text: 'Heads up: the nightly job also builds the invoices service.', at: Date.now() - 20.5 * 60_000 },
  // A note from one of Dewey's workers: for Dewey, not the owner, so one folded line.
  {
    kind: 'crew',
    id: 'mc2',
    direction: 'in',
    peer: { id: 'demo-worker', title: 'Bump Node in the workflows' },
    note: true,
    text: 'The release workflow pins Node 22 as well. Bump it in the same PR, or leave it for Friday?',
    at: Date.now() - 20.4 * 60_000,
  },
  { kind: 'assistant', id: 'ma1', text: 'Done: both workflows run on Node 24 now.', streaming: false, final: true, at: Date.now() - 20 * 60_000 },
  {
    kind: 'tool',
    id: 'mk0',
    name: CARD_TOOL,
    summary: '',
    status: 'ok',
    at: Date.now() - 20 * 60_000,
    input: {
      title: 'Cache the toolchain',
      text: 'The nightly job spends four minutes installing Node. I can cache it, which should cut that to seconds.',
      actions: [
        { label: 'Do it', reply: 'Yes, cache it' },
        { label: 'Not now', reply: 'Not now' },
      ],
    },
  },
  { kind: 'user', id: 'mk0r', text: 'Yes, cache it', at: Date.now() - 19 * 60_000 },
  {
    kind: 'user',
    id: 'm3',
    text: 'Please write up what changed for the team, including why Node 22 was pinned in the first place, what else depends on it, and what we should watch for over the next few nightly runs.',
    at: Date.now() - 10 * 60_000,
  },
  // A write-up the dork did itself (brainTools.ts: research, then artifact_save): its ack, the artifact's card, then the answer.
  { kind: 'assistant', id: 'ma2a', text: 'On it.', streaming: false, at: Date.now() - 9.8 * 60_000 },
  {
    kind: 'tool',
    id: 'mart0',
    name: ARTIFACT_TOOL,
    summary: 'Node 24 in the nightly build',
    status: 'ok',
    at: Date.now() - 9.2 * 60_000,
    input: { id: 'demo-doc', title: 'Node 24 in the nightly build', kind: 'doc', summary: 'Why 22 was pinned, what depends on it, what to watch' },
  },
  {
    kind: 'assistant',
    id: 'ma2',
    text: 'Node 22 was pinned when the bridge tests were flaky on 24, and that has since been fixed upstream, so the pin only kept us on an older runtime with no benefit left. Nothing else depends on it: the sandbox image, the desktop build and the site all install their own Node. Over the next few nightly runs, watch the bridge reconnect test and the native module build, which are the two places a runtime bump has bitten this repository before, and tell me if either one is slower than before.',
    streaming: false,
    final: true,
    at: Date.now() - 9 * 60_000,
  },
  { kind: 'user', id: 'm4', text: 'Who owns what now?', at: Date.now() - 5 * 60_000 },
  {
    kind: 'assistant',
    id: 'ma3',
    text: 'Fair. I sent the header worker one list and split the rest off:\n\n| Worker | Owns |\n| --- | --- |\n| Header worker | panel width, filled header and composer pills, rail spacing, dork name header, dark colours |\n| Worker faces + Workers tab | worker-face alignment and spacing, the sleeping-face clipping, the Workers-tab X bug |\n\nTo try the header locally:\n\n```sh\npnpm --filter @dorks/web dev\n```\n\nI will report as PRs land.',
    streaming: false,
    final: true,
    at: Date.now() - 4 * 60_000,
  },
  // A turn that worked and was sent back once (lib/dorkThread.ts): the narration between its tool calls and the over-long message the Stop
  // hook sent back are not drawn; only the ack and the rewrite are.
  { kind: 'user', id: 'm5', text: 'Is #804 in?', at: Date.now() - 3 * 60_000 },
  { kind: 'assistant', id: 'ma5a', text: 'Checking.', streaming: false, at: Date.now() - 3 * 60_000 + 1000 },
  { kind: 'tool', id: 'mt5a', name: 'Bash', summary: 'gh pr view 804', status: 'ok', at: Date.now() - 3 * 60_000 + 2000 },
  {
    kind: 'assistant',
    id: 'ma5b',
    text: "The pr804 branch here is only a local copy of the worker's branch, fetched for review, so I'll delete it.",
    streaming: false,
    at: Date.now() - 3 * 60_000 + 3000,
  },
  { kind: 'tool', id: 'mt5b', name: 'Bash', summary: 'git branch -D pr804', status: 'ok', at: Date.now() - 3 * 60_000 + 4000 },
  {
    kind: 'assistant',
    id: 'ma5c',
    text: 'PR #804 is still open and CI is pending. The worker reported that it reproduced the bug, then fixed it, and the review is waiting. I fetched its branch to look at the diff, which looks fine, and then deleted my local copy. Once CI passes it can merge, and after that the deploy will follow, which I will watch.',
    streaming: false,
    at: Date.now() - 3 * 60_000 + 5000,
  },
  {
    kind: 'assistant',
    id: 'ma5d',
    text: 'Not yet: #804 is waiting on CI, and the diff looks right. Want me to merge it once it goes green?',
    streaming: false,
    final: true,
    at: Date.now() - 3 * 60_000 + 6000,
  },
  { kind: 'turn', id: 'mt5', outcome: 'done', finalId: 'ma5d', durationMs: 40_000, at: Date.now() - 3 * 60_000 + 6000 },
  {
    kind: 'tool',
    id: 'mk1',
    name: CARD_TOOL,
    summary: '',
    status: 'ok',
    at: Date.now() - 4 * 60_000,
    input: {
      title: 'Watch the nightly runs',
      text: 'I can check the next three nightly runs each morning and only message you if one fails or gets slower.',
      actions: [
        { label: 'Set it up', reply: 'Yes, watch the next three nightly runs' },
        { label: 'Not now', reply: 'Not now' },
        { label: 'Open runs', url: 'https://github.com/acme/demo/actions' },
      ],
    },
  },
  // A worker start the Worker refused for want of GitHub (components/SetupCard.tsx): the failed dork_create draws as a Connect card.
  { kind: 'user', id: 'm5s', text: 'Can a worker fix the redirect loop on /login?', at: Date.now() - 70_000 },
  {
    kind: 'tool',
    id: 'mt5s',
    name: 'mcp__dorks__dork_create',
    summary: 'Fix the redirect loop on /login',
    status: 'error',
    preview: setupNeededText('github', 'Authorize your GitHub account first.'),
    at: Date.now() - 69_500,
  },
  { kind: 'assistant', id: 'ma5s', text: 'I need GitHub connected to start that worker. Connect it here and tell me to go ahead.', streaming: false, at: Date.now() - 69_000 },
  // A run of worker reports with nothing between them: one folded line (ReportRun), which opens to each report.
  {
    kind: 'crew',
    id: 'mr0',
    direction: 'in',
    note: false,
    peer: { id: 'demo-e2e', title: 'Fix E2E failure after theme PR #205' },
    text: 'Its turn ended: done\nFinal answer:\nReproduced it: the theme PR renamed the sidebar toggle, so the E2E selector finds nothing.',
    at: Date.now() - 68_000,
  },
  {
    kind: 'crew',
    id: 'mr1',
    direction: 'in',
    note: false,
    peer: { id: 'demo-pages', title: 'Hide Pages module' },
    text: 'Its turn ended: done\nFinal answer:\nThe Pages module is hidden behind the workspace setting. PR #207 is open.',
    at: Date.now() - 67_000,
  },
  {
    kind: 'crew',
    id: 'mr2',
    direction: 'in',
    note: false,
    peer: { id: 'demo-e2e', title: 'Fix E2E failure after theme PR #205' },
    text: 'Its turn ended: done\nFinal answer:\nFixed the selector and two snapshots. PR #206 is open and CI is running.',
    at: Date.now() - 66_000,
  },
  {
    kind: 'crew',
    id: 'mr3',
    direction: 'in',
    note: false,
    peer: { id: 'demo-pages', title: 'Hide Pages module' },
    text: 'Its turn ended: done\nFinal answer:\nCI is green on #207 and the preview shows no Pages entry in the sidebar.',
    at: Date.now() - 65_000,
  },
  {
    kind: 'crew',
    id: 'mr4',
    direction: 'in',
    note: false,
    peer: { id: 'demo-e2e', title: 'Fix E2E failure after theme PR #205' },
    text: 'Its turn ended: done\nFinal answer:\nCI is green on #206. Ready to merge.',
    at: Date.now() - 64_000,
  },
  // A turn still running (lib/dorkThread.ts): the ack with dork_create shows; the narration after it, and the message the dork is on
  // now, wait under the typing dots.
  { kind: 'user', id: 'm6', text: 'Can you get the docs updated for it too?', at: Date.now() - 60_000 },
  { kind: 'assistant', id: 'ma6a', text: 'On it.', streaming: false, at: Date.now() - 59_000 },
  { kind: 'tool', id: 'mt6a', name: 'mcp__dorks__dork_create', summary: 'Update the docs for #804', status: 'ok', at: Date.now() - 58_000 },
  { kind: 'assistant', id: 'ma6b', text: "The docs live in two places, so I'll check which one the worker should own first.", streaming: false, at: Date.now() - 50_000 },
  { kind: 'tool', id: 'mt6b', name: 'Bash', summary: 'ls docs', status: 'ok', at: Date.now() - 49_000 },
  { kind: 'assistant', id: 'ma6c', text: 'A worker is on docs/modes.md; the README needs nothing.', streaming: false, at: Date.now() - 40_000 },
  // A report as the thread's last row, right above the composer.
  {
    kind: 'crew',
    id: 'mr5',
    direction: 'in',
    note: false,
    peer: { id: 'demo-pages', title: 'Hide Pages module' },
    text: 'Its turn ended: done\nFinal answer:\nDocs updated in docs/modes.md. PR #208 is open.',
    at: Date.now() - 30_000,
  },
]

/** `connect=1`: a dork with no model yet answers its first message with the connect card (apps/cloud/src/runtime/modelCredentials.ts). */
const connectBlocks: Block[] = [
  { kind: 'user', id: 'c0', text: 'Hey! Can you keep an eye on my PRs this week?', at: Date.now() - 60_000 },
  { kind: 'assistant', id: 'ca0', text: "I need a model to think with. Connect yours and I'll answer.", streaming: false, final: true, at: Date.now() - 58_000 },
  {
    kind: 'input',
    id: 'ci0',
    requestId: 'demo-connect',
    title: 'Connect a model',
    description: 'Paste one key, or sign in with OpenRouter. It bills your own account, and the dork never sees it.',
    fields: [
      { name: 'ANTHROPIC_KEY', label: 'Anthropic API key', kind: 'secret', optional: true, description: 'sk-ant-…', url: 'https://platform.claude.com/settings/keys' },
      { name: 'XAI_KEY', label: 'xAI API key', kind: 'secret', optional: true, description: 'xai-…', url: 'https://console.x.ai' },
      { name: 'GOOGLE_KEY', label: 'Gemini API key', kind: 'secret', optional: true, url: 'https://aistudio.google.com/apikey' },
    ],
    link: {
      label: 'Sign in with OpenRouter',
      url: 'https://openrouter.ai/auth?callback_url=https%3A%2F%2Fapi.dorks.build%2Foauth%2Fopenrouter%2Fcallback%2Fdemo&code_challenge=demo&code_challenge_method=S256',
    },
    platform: true,
    status: 'pending',
    at: Date.now() - 58_000,
  },
]

/** `send=1`: the thread's last two messages have not gone through: one is still sending, one could not be sent (Retry, Delete). */
const unsentBlocks: Block[] = [
  { kind: 'user', id: 'us0', key: 'us0', text: 'Can you add a keyboard shortcut for New Chat?', at: Date.now() - 20_000, send: 'failed' },
  { kind: 'user', id: 'us1', key: 'us1', text: 'Make the invoices table sortable by due date, newest first.', at: Date.now() - 2_000, send: 'sending' },
]

/** The app frame with a scripted conversation and no server: for looking at the design (dev builds only). */
/** The demo's tool calls carry no times of their own: space them a few minutes apart, oldest first, so Progress shows its "ago" column. */
const initialBlocks: Block[] = demoBlocks.map((b, i) => (b.kind === 'tool' && b.at === undefined ? { ...b, at: Date.now() - (demoBlocks.length - i) * 3 * 60_000 } : b))

/** `connect=1`: cards answerable as in a thread (a client that reaches no server: Continue shows its error). */
function DemoCardsProvider({ on, children }: { on: boolean; children: React.ReactNode }) {
  const [client] = useState(() => (on ? createClient({ baseUrl: 'http://127.0.0.1:9', token: 'demo' }) : null))
  if (!client) return <>{children}</>
  return (
    <DorksProvider client={client}>
      <LocalAccessProvider dorkId="demo" agent="Dewey">
        {children}
      </LocalAccessProvider>
    </DorksProvider>
  )
}

const SCROLL_START = { true: 'start', false: 'end' } as const

/**
 * `restarted=1`: the events of a worker whose box restarted while four subagents ran, folded as the app folds them. Their calls never
 * got a result and no turn ended; the new bridge said idle, then the agent carried on. None of the four may still read running.
 */
function restartedBlocks(): Block[] {
  const t0 = Date.now() - 84 * 60_000
  const events: object[] = [{ type: 'user_message', text: 'Make sending feel instant, and check read receipts.' }]
  events.push({ type: 'status', state: 'working' }, { type: 'assistant_message', messageId: 'r1', text: 'Mapping the send path with four explorers.' })
  for (const [i, where] of ['web', 'server', 'bridge', 'mobile'].entries()) {
    const description = `Explore local send path (${where})`
    events.push({ type: 'tool_use', toolId: `ag${i}`, name: 'Agent', summary: description, input: { description, subagent_type: 'Explore', prompt: `Trace the send path in ${where}.` } })
    events.push({
      type: 'tool_use',
      toolId: `ag${i}c`,
      name: 'Bash',
      summary: 'rg -n sendMessage',
      input: { command: 'rg -n sendMessage', description: 'Searching for sendMessage' },
      parentId: `ag${i}`,
    })
  }
  events.push({ type: 'status', state: 'idle' }, { type: 'user_message', text: 'Carry on where you left off (after restart).' }, { type: 'status', state: 'working' })
  events.push({ type: 'tool_use', toolId: 'r2', name: 'Read', summary: 'apps/web/src/lib/send.ts', input: { file_path: 'apps/web/src/lib/send.ts' } })
  return foldHistory(events.map((e, i) => ({ seq: i + 1, dorkId: 'demo', ts: t0 + i * 60_000, ...e }) as ClientEvent)).blocks
}

/** `dork=<id>`: whose face (and colour) the thread wears; Dewey by default. */
const faceOf = (dork?: string) => dork ?? 'dewey'

export function Demo() {
  const { look, worker: asWorker, dork, connect, send: unsent, picker: pickerOpen, dictate, restarted } = useSearch({ from: '/dev/chat' })
  useEffect(() => {
    if (pickerOpen) document.querySelector<HTMLElement>('[data-model-trigger]')?.click()
  }, [pickerOpen])
  // Dictation on the scripted provider (lib/dictation/mock.ts): `dictate=1` starts it on load, `dictate=off` has no key saved yet.
  // `dictate=mic` opens the real microphone instead, with no provider to hear it: the grant fails after four seconds.
  const [dictationKey, setDictationKey] = useState(dictate !== 'off')
  const demoDictation = useMemo<DictationHost>(
    () => ({
      settings: { provider: dictate === 'mic' ? 'google' : 'mock', connected: dictationKey },
      grant: async () => {
        if (dictate !== 'mic') return { provider: 'mock', model: 'mock', token: 'mock', startBy: Date.now() + 60_000, expiresAt: Date.now() + 11 * 60_000, languages: [] }
        await new Promise((done) => setTimeout(done, 4000))
        throw new DictationFailed('unavailable', 'The demo has no speech-to-text behind its microphone.')
      },
      saveKey: async (key) => setDictationKey(!!key),
    }),
    [dictationKey, dictate],
  )
  useEffect(() => {
    if (dictate === true) document.querySelector<HTMLElement>('[data-dictation-trigger]')?.click()
  }, [dictate])
  const seed = faceOf(dork)
  // `look=messages`: a dork's thread (Dewey): its name in the centred header, no title and no index ticks. `worker=1` (or neither): a
  // worker's page, a coding session with its own title, the index ticks and its details.
  // The same rule as the app's (lib/screenKind.ts): Dewey is a nerd with no parent, the worker page a coding session.
  const chrome = screenChrome(look === 'messages' && !asWorker ? DEWEY : { mode: 'code' })
  const messages = chrome.look === 'messages'
  const edges = threadEdges(messages, false)
  const [blocks, setBlocks] = useState(() => (messages ? (connect ? connectBlocks : unsent ? [...messageBlocks, ...unsentBlocks] : messageBlocks) : restarted ? restartedBlocks() : initialBlocks))
  const [text, setText] = useState('')
  const [stopped, setStopped] = useState(!!unsent)
  const [showNew, setShowNew] = useState(false)
  // The model menu's choice, as a session keeps it: Claude's known models, Opus at high effort to start.
  const [demoModel, setDemoModel] = useState<{ model?: string; effort?: string; fast: boolean }>({ model: 'opus', effort: 'high', fast: false })

  const demoPicker: ModelPicker = {
    choices: claudeModelChoices(undefined),
    ...demoModel,
    active: { model: 'claude-opus-5-6', effort: demoModel.effort },
    onChange: (model, effort, fast) => setDemoModel({ model, effort, fast }),
  }
  const [repo, setRepo] = useState('acme/demo')
  const [provider, setProvider] = useState<AgentProvider>('claude')
  const [detailsOpen, setDetailsOpen] = useDetailsOpen(undefined, true)
  // `#/dev/chat?worker=1&top=1` (hash): the transcript from its top, details closed, as a preview link.
  const fromTop = window.location.hash.includes('top=1')
  useEffect(() => {
    if (fromTop) setDetailsOpen(false)
  }, [fromTop, setDetailsOpen])
  const wide = useWide()
  const [reply, setReply] = useState<Reply>()
  const [demoPr, setDemoPr] = useState(DEMO_PR)
  const demoPullRequest: PullRequestPanelData = {
    view: demoPr,
    refresh: () => {},
    merge: async (method) => {
      await new Promise((r) => setTimeout(r, 600))
      // Behind a base that requires up-to-date branches: the base comes in and GitHub merges once the checks pass.
      setDemoPr((p) => (p.mergeableState === 'behind' ? { ...p, mergeableState: 'blocked', autoMerge: true } : { ...p, state: 'merged', mergedAt: Date.now(), mergedBy: p.author }))
      console.info('demo merge', method)
    },
    markReady: async () => {
      await new Promise((r) => setTimeout(r, 600))
      setDemoPr((p) => ({ ...p, draft: false, mergeableState: 'clean' }))
    },
  }
  const demoCurrent = stopped ? {} : currentStep(blocks)
  const openSteps = (keys: string[]) => {
    progressStore.show(keys)
    setDetailsOpen(true)
  }
  const send = (message = withReply(reply, text)) => {
    const id = crypto.randomUUID()
    setReply(undefined)
    setBlocks((current) => [
      ...current,
      { kind: 'user', id, text: message, at: Date.now() },
      { kind: 'assistant', id: `${id}-notice`, text: 'Preview only. No agent is connected.', streaming: false, at: Date.now() },
    ])
    setText('')
    setShowNew(false)
  }
  // `send=1`: Retry sends it again (it goes through after a moment); Delete takes it out.
  const sendControls = {
    retry: (id: string) => {
      const mark = (send?: 'sending') => setBlocks((bs) => bs.map((b) => (b.id === id && b.kind === 'user' ? { ...b, send } : b)))
      mark('sending')
      setTimeout(() => mark(), 1500)
    },
    discard: (id: string) => setBlocks((bs) => bs.filter((b) => b.id !== id)),
  }
  const demoPreviews = {
    servers: details.previews ?? [],
    onOpen: wide
      ? (url: string) => {
          requestPreview(url)
          setDetailsOpen(true)
        }
      : undefined,
  }
  const stop = () => {
    setStopped(true)
    setBlocks((current) => {
      const at = Date.now()
      const prompt = current.findLast((block) => block.kind === 'user')
      return [...current, { kind: 'turn', id: crypto.randomUUID(), outcome: 'stopped', durationMs: at - (prompt?.at ?? at), at }]
    })
  }

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('tab') === 'simulator') requestSimulator()
  }, [])

  return (
    <DictationHostProvider host={demoDictation}>
      <PeerKinds.Provider value={DEMO_PEERS}>
        <FrameLayout
          sidebar={
            <AppSidebarView
              chats={
                messages
                  ? dorkChats.map((c) => (c.id === 'preview' ? { ...c, working: !stopped, state: stopped ? ('idle' as const) : ('working' as const) } : c))
                  : chats.map((c) => (c.id === 'preview' ? { ...c, working: !stopped, state: stopped ? 'idle' : 'working' } : c))
              }
              chatTo="/dev/chat"
              orderKey="dorks.demo.chat-preview"
            />
          }
        >
          <ChatSplit
            details={
              detailsOpen && !showNew && !messages ? (
                <ChatDetails
                  sessionId="preview"
                  data={{
                    ...details,
                    transcript: blocks,
                    progress: progressTurns(blocks),
                    tasks: latestTasks(blocks),
                    pullRequest: demoPullRequest,
                    usePullRequest: useDemoStackPr,
                    workspace: DEMO_WORKSPACE,
                  }}
                  onClose={() => setDetailsOpen(false)}
                  onGrab={(snippet) => setText((t) => (t ? `${t}\n\n` : '') + snippet)}
                  onAsk={setText}
                />
              ) : undefined
            }
          >
            <div className="relative flex min-w-0 flex-1 flex-col">
              <DemoHeader messages={messages} stopped={stopped} showNew={showNew} detailsOpen={detailsOpen} onShowDetails={() => setDetailsOpen(true)} />
              {showNew ? (
                <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-4 py-8">
                  <div className="space-y-2">
                    <h2 className="text-lg font-medium">What should we work on?</h2>
                    <p className="text-sm text-muted-foreground">Choose a repository and agent, then describe the change you want.</p>
                  </div>
                  <div className="-mx-4">
                    <Composer
                      text={text}
                      setText={setText}
                      environment={{ builds: [], repositories: [], value: { buildId: null, repo }, onChange: (e) => setRepo(e.repo) }}
                      provider={provider}
                      setProvider={setProvider}
                      onSubmit={() => send()}
                      pending={false}
                    />
                  </div>
                </div>
              ) : (
                <section className="relative flex min-h-0 flex-1 flex-col" aria-label="thread" data-screen={chrome.kind}>
                  <MessageScrollerProvider autoScroll={!fromTop} defaultScrollPosition={SCROLL_START[String(fromTop) as 'true' | 'false']}>
                    <MessageScroller className={`@container/thread ${edges.scroller}`}>
                      <MessageScrollerViewport aria-label="Worker transcript" className="[scrollbar-gutter:auto]! [scrollbar-width:none]! [&::-webkit-scrollbar]:hidden">
                        <MessageScrollerContent
                          className={`mx-auto w-full max-w-(--chat-width) gap-(--thread-gap) [--card-inset:11px] ${messages ? '[--thread-gap:0.75rem] px-5' : 'px-[33px]'} ${edges.content}`}
                          data-testid="transcript"
                        >
                          <ShownPreviews.Provider value={demoPreviews}>
                            <DemoCardsProvider on={!!connect}>
                              <SendControls.Provider value={sendControls}>
                                <ChatMessages
                                  look={messages ? 'messages' : 'transcript'}
                                  avatar={{ seed }}
                                  typing={messages && !stopped}
                                  working={!stopped}
                                  blocks={blocks}
                                  agent="Claude"
                                  onOpenSteps={openSteps}
                                  onReply={(quoted, draft) => {
                                    setReply(quoted)
                                    if (draft) setText((t) => (t.trim() ? `${t}\n\n${draft}` : draft))
                                  }}
                                  onReplySend={(quoted, answer) => send(withReply(quoted, answer))}
                                  onCardReply={async (reply) => send(reply)}
                                />
                              </SendControls.Provider>
                            </DemoCardsProvider>
                          </ShownPreviews.Provider>
                          {chrome.end === 'typing' ? (
                            <DorkTyping state={stopped ? 'idle' : 'working'} live="live" avatar={{ seed }} />
                          ) : (
                            <AgentStatus
                              seed={seed}
                              state={stopped ? 'idle' : 'working'}
                              live="live"
                              tool={demoCurrent.tool}
                              since={demoCurrent.since}
                              onOpen={() => openSteps(demoCurrent.tool ? [demoCurrent.tool.id] : [])}
                              agents={stopped ? [] : subagents(blocks)}
                              onOpenAgent={(id) => {
                                setDetailsOpen(true)
                                requestAgent(id)
                              }}
                            />
                          )}
                        </MessageScrollerContent>
                      </MessageScrollerViewport>
                      <TopFade hidden={messages} />
                      <ChatToc blocks={blocks} hidden={!chrome.toc} />
                      <MessageScrollerButton className="data-[direction=end]:bottom-[calc(var(--composer-h,0px)+1rem)]" />
                    </MessageScroller>
                  </MessageScrollerProvider>
                  <ComposerSlot floating={messages}>
                    <Composer
                      text={text}
                      setText={setText}
                      repo={repo}
                      provider="claude"
                      picker={demoPicker}
                      onSubmit={() => send()}
                      reply={reply}
                      onClearReply={() => setReply(undefined)}
                      pending={false}
                      mentions={demoMentions}
                      sendTo={() => () => send()}
                      bare={chrome.composer === 'message'}
                      placeholder={composerPlaceholder(chrome, DEWEY.title, stopped ? undefined : 'Enter to send now, Alt Enter to queue')}
                      onStop={stopped ? undefined : stop}
                    />
                  </ComposerSlot>
                </section>
              )}
            </div>
          </ChatSplit>
        </FrameLayout>
      </PeerKinds.Provider>
    </DictationHostProvider>
  )
}
