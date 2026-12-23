# Dorks architecture

The Worker owns accounts, workspaces, workers and provisioning. Web and iPhone clients read that state. The desktop shell embeds the web app and starts the Mac companion. The companion forwards workspace requests with the stored account session. It also hosts local access and starts the bridge for local workers. A local worker still has its transcript and lifecycle on the Worker.

## The companion (`apps/server`)

The companion binds to loopback. A cloud worker reaches it through a WebSocket the companion opened to the relay after pairing. Relay admission follows the identity that paired the Mac, even if an org member can see the same cloud worker. Worker switches for local access still apply after relay admission. See [local access](local-access.md) and [local workers](local-dorks.md).

### Companion API (loopback HTTP)

The [Hono router](../apps/server/src/http/ui.ts) is the source for routes and auth. In the desktop sign-in flow, the app receives a `dorks://auth` link with `code` and `state` and sends both to `POST /api/cloud/sign-in/finish` with its dev owner token. The companion then pairs the Mac. The account session stays on the companion.

The [shell contract](../apps/desktop/src-tauri/crates/shell-core/src/contract.rs) covers startup, health and shutdown. Store the database and its encryption material together when moving companion data. See [configuration](env.md) and [desktop development](desktop.md).

## Live updates

The companion uses SSE for local account and settings invalidation. The [Worker token routes](../apps/cloud/src/realtime/routes.ts) grant scoped s2 access for an org feed and for each transcript. Web reaches them through the companion. iPhone calls the Worker directly.

For a transcript, the cursor returned with the newest page is the boundary between the REST snapshot and the live stream. It must precede any incomplete multipart record. Older Workers lack that cursor and clients fall back to a REST catch-up. A growing message keeps its sequence number, so REST catch-up includes the last seen row. See [the cloud feed client](../packages/client/src/cloud-live.ts) and [the transcript feed](../packages/client/src/events.ts).

Optimistic writes stay applied across reads that started before the server confirmed the write. GitHub merges keep their optimistic state until the poller records the result. See [the client](../packages/client/src/client.ts) and [store](../packages/client/src/store.ts).

## Worker API

Follow the [Worker routes](../apps/cloud/src/runtime/api.ts), [client types](../packages/client/src/types.ts), and [shared wire schemas](../packages/shared/src). Make changes additive so installed clients and bridges can roll forward independently.

A queued message is sent at a turn boundary. Steering joins an active turn. Stop holds the queue and saves a steer the agent has yet to read for the next turn. Clients group work between user messages, which can arrive before a turn boundary. Older transcripts lack final answer and outcome metadata. The final message ID is assigned at the transport, while the web app's [projection](../apps/web/src/lib/chatWork.ts) decides what stays visible.

## Bridge protocol

The bridge makes outbound HTTPS calls to the [Worker](../apps/cloud/src/runtime/bridge.ts) and writes transcript events and command acknowledgments to s2. Use the [frame schemas](../packages/shared/src/bridge.ts), [proof implementation](../packages/shared/src/bridgeProof.ts) and [record shapes](../packages/shared/src/s2Records.ts) for wire details.

### Agents

Adapters normalize provider output for the shared transcript pipeline. Claude steering uses a human-origin immediate message. Codex may need to send a new turn when the old turn ends during steering. ACP adapters can receive concurrent prompts and apply the completion gates only after they settle. For changes to the common lifecycle, verify with both Claude and Codex. The [bridge fixtures](../infra/bridge/test/fixtures) cover protocol boundaries. [Boat](boat.md) describes live sign-in.

### Final answers (yapgate)

The transcript keeps the agent's original answer. Condensation affects its display and worker preview. [The acceptance checks](../infra/bridge/src/condense.ts) preserve evidence links, images and code fences.

### Transport (`S2Transport`)

The connect fence makes an old bridge stop appending when its replacement comes online. A command commits when its acknowledgment is durable in events, not when it returns from the agent. Acknowledgments can arrive out of order. An unacknowledged command can be replayed after restart. See [the transport](../infra/bridge/src/s2/transport.ts) and [transport tests](../infra/bridge/test).

### Mentions

Typing `@` opens a small menu at the caret with the dorks, the workers of the chat's crew and on its build, the org's repositories, then files. Typing filters every section at once. Typing `#` offers the crew's pull requests (open first, then merged) by number, title, branch or repository; a number, `owner/name#12` or a PR address typed after the `#` is offered even when it is not listed. A picked worker or dork shows in the box as a chip (`@Fix login`) and is stored as `@[title](dork:id)`, so the agent can reach it by id. A pull request is stored as `@[owner/name#12](https://github.com/owner/name/pull/12)` and a repository as `@[owner/name](https://github.com/owner/name)`; your bubble draws them as inline references, and a PR opens in its Chat details tab. While the draft mentions a worker or dork (never for a PR or repository), the composer shows a second button, Send to <name> (⌘ Enter), which passes the text to that chat instead. Without a mention there is only Send. While the agent works, Enter sends now: the message goes into the running turn and the agent reads it at once. ⌥ Enter (and ⌘ Enter without a mention) queues it for after the turn instead. A file suggestion comes from the last indexed working tree, so suggestions still work while the box sleeps. Slash commands are provider-specific. See the [composer](../apps/web/src/components/ComposerMenu.tsx), [mention tokens](../apps/web/src/lib/mentionTokens.ts) and [skills](skills.md).

### Files

Workspace edits go to the live bridge. The version hash from a read guards against overwriting a file the agent changed meanwhile. See [the bridge implementation](../infra/bridge/src/workspace.ts) and [workspace schemas](../packages/shared/src/workspace.ts).

### Preview proxy

The hosted port usually belongs to the bridge's reverse proxy, which inserts the picker overlay for documents served inside the app. The dev server keeps its own port. Hosted URLs survive resume, so the bridge restores their proxy listeners on the same ports. See [the proxy](../infra/bridge/src/preview-proxy.ts) and [threat model](../SECURITY.md).
