import type { AppErrorCode, CommandFrame, FromBridge, LinkCard, PrRef, ResizeReply, ResizeRequest, SharedFile, SkillBundle, SkillBundles, ToBridge } from "@dorks/shared";
import type { FinalAnswer } from "./s2/normalize";

export interface CommandEntry {
  cid: string;
  frame: CommandFrame;
}

/** What the push rpc may return. `{ ok: false, expectedBseq }` reports a gap. */
export type PushResult = void | null | { expectedBseq?: number } | Record<string, unknown>;

/** The bridge's whole view of the backend. `S2Transport` (s2/transport.ts) is the real one; tests plug in a fake. */
export interface Transport {
  /** Handshake. Resolves with the last bseq the backend stored; rejects with `{ data: { code: "sleeping" } }` when the box should not run. */
  connect(): Promise<{ afterBridgeSeq: number }>;
  push(frames: FromBridge[]): Promise<PushResult>;
  heartbeat(agentWorking?: boolean): Promise<void>;
  /** The only way secrets are obtained (a signed rpc to the Worker; never part of the commands stream). */
  configure(): Promise<Extract<ToBridge, { t: "configure" }> | null>;
  ghToken(authorEmail?: string | null): Promise<string | null>;
  /** The snapshot of unacknowledged commands; delivered again whenever it changes and after every reconnect. */
  subscribeCommands(onCommands: (cmds: CommandEntry[]) => void, onError: () => void): () => void;
  /** Idempotent. `auto`: the gh shim saw this dork create the PR; `agent`: the agent asked (`dorks pr sub`). */
  /** `lead`: take responsibility for the PR from any other chat subscribed to it (docs/autonomy.md, "One chat per PR"). */
  subscribePr(ref: PrRef, source: "auto" | "agent", lead?: boolean): Promise<void>;
  unsubscribePr(ref: PrRef): Promise<void>;
  /** Hosts a port of this box and shows it in the owner's Artifacts as a running preview; resolves with the stored preview. */
  /** `via`: the preview proxy's port in front of `port` (src/preview-proxy.ts); the provider hosts that one instead. */
  showPreview(port: number, opts: { title?: string; localhost?: boolean; via?: number }): Promise<{ port: number; url: string; title?: string }>;
  /** Takes the previews of these ports out of the owner's Artifacts: their servers ended. */
  hidePreviews(ports: number[]): Promise<unknown>;
  /** Stores a screenshot (base64 PNG/JPEG/WebP/GIF) for the owner; resolves with its id, which `dorks-image:<id>` names in markdown. */
  shareImage(data: string, caption?: string): Promise<{ id: string; width?: number; height?: number }>;
  /** Stores a file for the owner to download (`file_share`, at most MAX_SHARED_FILE_BYTES); @dorks/shared fileMarkdown names it in a message. */
  shareFile(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<SharedFile>;
  /** A link's card (the backend reads the page's meta tags, guarded); `reason` says why a card is the fallback one. Markdown names it as `[text](url "dorks-link")`. */
  shareLink(url: string): Promise<{ card: LinkCard; reason?: string }>;
  /** The agent's machine_* tools (docs/builds.md): one op, `action` picks get, draft, run, logs or submit. Scoped by the server to this dork's build. */
  build(args: Record<string, unknown>): Promise<unknown>;
  /** Local access (docs/local-access.md): `action` request asks to run a command or read a file on the owner's computer, wait waits for the answer. */
  local(args: Record<string, unknown>): Promise<unknown>;
  /** Secure inputs (docs/secure-inputs.md): `action` request asks the owner for values, wait waits for the answer, values fetches them. */
  input(args: Record<string, unknown>): Promise<unknown>;
  /** The vault (docs/vault.md): `action` list lists items (never values); use, save and delete ask the owner (an Allow / Deny card); wait waits for the answer. */
  vault(args: Record<string, unknown>): Promise<unknown>;
  /** Crew tools (docs/crew.md): `{tool, args}` from a coordinator's or worker's MCP server, scoped by the server to this dork's crew. */
  crew(args: Record<string, unknown>): Promise<unknown>;
  /** The job_* MCP tools (docs/automations.md, "Standing jobs"): `action` list, create, update or delete this dork's own standing jobs. */
  job(args: Record<string, unknown>): Promise<unknown>;
  /** The self_* MCP tools (docs/self-config.md): `action` get, update, skill or connection, on this dork's own setup. */
  self(args: Record<string, unknown>): Promise<unknown>;
  /** The comment_* MCP tools: the owner's comments on the running preview (docs/architecture.md, "Preview comments"). */
  comment(args: Record<string, unknown>): Promise<unknown>;
  /** The run_wait MCP tool (docs/autonomy.md, "Waiting for a run"): the Worker wakes this worker when the GitHub Actions run ends. */
  runWait(args: Record<string, unknown>): Promise<unknown>;
  /** The wait_for / wait_list / wait_cancel MCP tools (docs/autonomy.md): durable Worker-side waits that let the box sleep. */
  wait(args: Record<string, unknown>): Promise<unknown>;
  /** The feedback_send MCP tool (docs/feedback.md): the server files the report as an issue in the Dorks repository. */
  feedback(args: Record<string, unknown>): Promise<unknown>;
  /** A Linux worker's hosted iOS simulator (docs/mac-workers.md): `action` is one of SIMULATOR_ACTIONS. The Worker holds the Run Cloud key. */
  simulator(args: Record<string, unknown>): Promise<unknown>;
  /** The ship_verify MCP tool: the agent's check of a merged PR's live deployment (docs/shipping.md, "The agent"). */
  ship(args: Record<string, unknown>): Promise<unknown>;
  /** The telemetry_query MCP tool: this box's own Sentry environment, read by the server with its token (dorks-cloud prodlike/traces.ts). */
  telemetry(args: Record<string, unknown>): Promise<unknown>;
  /** Grow on demand (docs/resize.md): asks the Worker for a bigger machine. `resizing`: a `checkpoint` command follows and the box stops. */
  resize(req: ResizeRequest): Promise<ResizeReply>;
  /** The debug_* MCP tools (docs/debugging.md): this dork, or the one a debug ID names, read-only; the server scrubs secrets. */
  debug(args: Record<string, unknown>): Promise<unknown>;
  /** Candidate verification lifecycle and evidence publication. */
  verification(args: Record<string, unknown>): Promise<unknown>;
  /**
   * A current access token for the owner's OAuth MCP server `name` (docs/mcp.md, "OAuth"). `stale` is a token the server just
   * refused, so the backend refreshes even before it expires.
   */
  mcpToken(name: string, stale?: string): Promise<{ authorization: string; expiresAt: number | null }>;
  /** A fresh ChatGPT access token for Codex (Dorks' own sign-in, docs/boat.md), after Codex reported the current one refused. */
  codexToken(): Promise<{ accessToken: string; accountId: string; planType: string | null }>;
  /** One of the owner's skills (docs/skills.md): its files, fetched when `configure` lists a digest this box does not have. */
  skill(name: string): Promise<SkillBundle>;
  /** Many of them in one round trip; `rest` names the ones left for another call. An older Worker refuses it: use `skill`. */
  skills(names: string[]): Promise<SkillBundles>;
  /** An image the owner attached to one of this dork's messages, as base64; null when it is not this dork's. */
  getImage(id: string): Promise<{ mime: string; data: string } | null>;
  /** This dork's non-ended PR subscriptions (SubscriptionView[], validated by the caller), pushed on every change. */
  subscribeSubscriptions(onList: (views: unknown) => void, onError: () => void): () => void;
  /**
   * Answers the server's `call` frames (requests from the server to this bridge: the Files tab's reads and writes). A rejection with
   * an `invalid`, `not_found` or `conflict` `code` reaches the owner as that error; anything else as `failed`.
   */
  onCall?(handler: CallHandler): void;
  /** Each finished turn's final answer, once, as its turn_complete is written (the yapgate, condense.ts). */
  onFinalAnswer?(cb: (answer: FinalAnswer) => void): void;
  /** Fires each time the underlying connection comes back after a drop. */
  onReconnect(cb: () => void): () => void;
  /** True when an error means the backend will never accept this bridge (wrong secret / dork deleted): retrying is pointless. */
  isFatal(err: unknown): boolean;
  isSleeping(err: unknown): boolean;
  /** The backend's error code, if any: `event_too_large`, `too_many_frames`, ... */
  errorCode(err: unknown): AppErrorCode | undefined;
  close(): Promise<void>;
}

export type CallHandler = (op: string, args: Record<string, unknown>) => Promise<unknown>;
