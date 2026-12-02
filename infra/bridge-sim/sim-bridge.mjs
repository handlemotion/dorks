// Stand-in for the in-box bridge, speaking the same protocol (packages/shared/src/bridge.ts) on the WebSocket the server dials
// (docs/architecture.md, "Bridge protocol") without Claude, git or a sandbox.
// Usage: DORK_ID=… BRIDGE_SECRET=… BRIDGE_PORT=<port> node sim-bridge.mjs
//   commands  <- the server's commands snapshot (pushed on every change)
//   frames    -> the push rpc, batched (assistant text deltas coalesce for DELTA_BATCH_MS)
//   secrets   <- the configure / gh_token rpcs (never in the snapshot)

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";

const { DORK_ID: dorkId, BRIDGE_SECRET: secret } = process.env;
const port = Number(process.env.BRIDGE_PORT);
const DELTA_BATCH_MS = Number(process.env.DELTA_BATCH_MS ?? 150);
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 30_000);
const DELTAS = Number(process.env.SIM_DELTAS ?? 40); // fake text deltas per turn
const DELTA_GAP_MS = Number(process.env.SIM_DELTA_GAP_MS ?? 40);
if (!dorkId || !secret || !port) throw new Error("DORK_ID, BRIDGE_SECRET and BRIDGE_PORT are required");

// ---- a minimal bridge end of the protocol: listen, answer the server's handshake, rpc request/response, snapshot pushes
let ws = null;
let everConnected = false;
let nextId = 1;
const pendingRpc = new Map();
const waiters = [];
let onCommandsCb = null;
let lastCmds = null; // a snapshot can arrive before the handler is registered
const proofOf = (label, theirs, mine) => createHmac("sha256", secret).update(`${label}|${theirs}|${mine}`).digest("hex");
const sameHex = (a, b) => typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const wss = new WebSocketServer({ host: "127.0.0.1", port });
wss.on("error", (e) => {
  console.log(`[bridge-sim] cannot listen on ${port}: ${e.message}`);
  process.exit(1);
});
wss.on("connection", (sock) => {
  const mine = randomBytes(32).toString("hex");
  let theirs = null;
  let verified = false;
  sock.on("error", () => sock.terminate()); // a bad frame drops this socket, not the process
  sock.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return sock.close(1008);
    }
    if (!verified) {
      if (!theirs) {
        if (msg.t !== "hello" || !/^[0-9a-f]{64}$/.test(msg.nonce ?? "")) return sock.close(1008);
        theirs = msg.nonce;
        return sock.send(JSON.stringify({ t: "auth", dorkId, nonce: mine, proof: proofOf("bridge", theirs, mine) }));
      }
      if (msg.t !== "auth_ok" || !sameHex(msg.proof, proofOf("server", mine, theirs))) return sock.close(1008);
      verified = true;
      const old = ws;
      ws = sock;
      if (old) old.close(4000, "replaced");
      const again = everConnected;
      everConnected = true;
      for (const resolve of waiters.splice(0)) resolve();
      if (again) rpc("connect").catch(() => {});
      return;
    }
    if (ws === sock) onFrame(sock, msg);
  });
  sock.on("close", () => {
    if (ws !== sock) return;
    ws = null;
    for (const [id, p] of pendingRpc) {
      p.reject(new Error("connection lost"));
      pendingRpc.delete(id);
    }
  });
});
/** A frame on the verified socket: an rpc answer, a call from the server (the Files tab) or the commands snapshot. */
function onFrame(sock, msg) {
  if (msg.t === "res") {
    const p = pendingRpc.get(msg.id);
    if (!p) return;
    pendingRpc.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(Object.assign(new Error(msg.error?.message ?? "rpc failed"), { data: msg.error }));
  } else if (msg.t === "call") {
    answerCall(sock, msg);
  } else if (msg.t === "commands") {
    lastCmds = msg.cmds;
    onCommandsCb?.(msg.cmds);
  }
}
const connected = () => (ws ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve)));
async function rpc(op, args = {}) {
  await connected();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pendingRpc.set(id, { resolve, reject });
    ws.send(JSON.stringify({ t: "rpc", id, op, args }));
  });
}
const client = {
  mutation: (op, args) => rpc(op, args),
  action: (op, args) => rpc(op, args),
  onUpdate: (cb) => {
    onCommandsCb = cb;
    if (lastCmds) cb(lastCmds);
  },
};
const log = (...a) => console.log(`[bridge-sim ${dorkId.slice(-6)}]`, ...a);
let bseq = 0;
let sessionId = null;
const seenMsg = new Set();
const handled = new Set(); // command ids already processed (the subscription re-emits until the ack lands)

// ---- outbound: ordered queue, flushed at most every DELTA_BATCH_MS; deltas coalesce into one raw event
// Delivery is lossless: a batch is retried (capped backoff) until the backend accepts it, and the backend only accepts events
// numbered exactly stored+1 (bridge.push returns { ok: false, expectedBseq } on a gap), so unconfirmed events stay in `history`
// and are replayed from `expectedBseq`. Limits: bridge.push takes at most 500 frames per call.
const MAX_FRAMES_PER_PUSH = 400;
const MAX_EVENT_BYTES = 256 * 1024; // the backend rejects a push holding a bigger event (`event_too_large`)
const BASE_BACKOFF_MS = Number(process.env.PUSH_BACKOFF_MS ?? 500);
const MAX_BACKOFF_MS = 15_000;
let queue = [];
let history = []; // event frames not yet confirmed by the backend, ascending bseq
let deltaText = "";
let timer = null;
let pushing = Promise.resolve();
const eventFrame = (raw) => {
  const frame = { t: "event", bseq: ++bseq, raw };
  if (eventBytes(frame) > MAX_EVENT_BYTES) truncate(frame);
  queue.push(frame);
  history.push(frame);
};
const deltaRaw = (text) => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const eventBytes = (f) => new TextEncoder().encode(JSON.stringify(f.raw)).length;
// An event that can never be accepted is replaced in place by a stub with the same bseq: dropping it would leave a gap, and
// retrying it would wedge every frame queued behind it (turn_idle, acks, flushed).
const truncate = (f) => {
  log(`event ${f.bseq} too large, sending a truncation stub`);
  f.raw = { type: "truncated", truncated: true, was: String(f.raw?.type ?? "unknown") };
};

async function pushAll(frames) {
  for (let i = 0; i < frames.length; i += MAX_FRAMES_PER_PUSH) await pushChunk(frames.slice(i, i + MAX_FRAMES_PER_PUSH));
}
async function pushChunk(chunk) {
  let lastGap = 0;
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await client.mutation("push", { frames: chunk });
    } catch (e) {
      const code = e?.data?.code;
      if (code === "too_many_frames" && chunk.length > 1) {
        // split and send in order
        const half = chunk.length >> 1;
        await pushChunk(chunk.slice(0, half));
        return pushChunk(chunk.slice(half));
      }
      if (code === "event_too_large") {
        const big = chunk.filter((f) => f.t === "event" && eventBytes(f) > MAX_EVENT_BYTES);
        const victims = big.length
          ? big
          : chunk
              .filter((f) => f.t === "event")
              .sort((a, b) => eventBytes(b) - eventBytes(a))
              .slice(0, 1);
        if (victims.length) {
          victims.forEach(truncate);
          continue;
        }
      }
      log(`push failed (attempt ${attempt + 1}), retrying:`, String(code ?? e.message ?? e).slice(0, 120));
      await wait(Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS));
      continue;
    }
    if (r?.ok === false && typeof r.expectedBseq === "number") {
      // Gap: the backend stopped at expectedBseq. Resend everything from there, then this batch's control frames (idempotent).
      log("gap: backend expects bseq", r.expectedBseq);
      if (r.expectedBseq === lastGap) await wait(Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS)); // not advancing: do not hot-loop
      lastGap = r.expectedBseq;
      const replay = history.filter((f) => f.bseq >= r.expectedBseq);
      if (!replay.length || replay[0].bseq !== r.expectedBseq) log(`cannot replay from ${r.expectedBseq} (oldest unconfirmed: ${history[0]?.bseq})`);
      return pushAll([...replay, ...chunk.filter((f) => f.t !== "event")]);
    }
    const top = chunk.reduce((m, f) => (f.t === "event" ? Math.max(m, f.bseq) : m), 0);
    history = history.filter((f) => f.bseq > top); // confirmed
    return r;
  }
}

const flushNow = () => {
  clearTimeout(timer);
  timer = null;
  if (deltaText) {
    eventFrame(deltaRaw(deltaText));
    deltaText = "";
  }
  if (!queue.length) return pushing;
  const frames = queue;
  queue = [];
  pushing = pushing.then(() => pushAll(frames));
  return pushing;
};
const schedule = () => (timer ??= setTimeout(flushNow, DELTA_BATCH_MS));
const ev = (raw) => {
  if (raw.type === "stream_event" && raw.event?.type === "content_block_delta" && raw.event.delta?.type === "text_delta") {
    deltaText += raw.event.delta.text;
    return schedule();
  }
  if (deltaText) {
    // keep order: pending text goes out before whatever comes next
    eventFrame(deltaRaw(deltaText));
    deltaText = "";
  }
  eventFrame(raw);
  schedule();
};
const sendNow = (frame) => {
  queue.push(frame);
  return flushNow();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let aborted = false;
// What a real bridge relays from the CLI's `initialize` answer.
const SIM_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// What the composer's `/` and `@` menus offer (the real bridge relays the CLI's `initialize` commands and `git ls-files`).
const SIM_COMMANDS = [
  { name: "code-review", description: "Review the changes since a fixed point along Standards and Spec. (user)" },
  { name: "tdd", description: "Test-driven development: red, green, refactor. (user)" },
  { name: "release-notes", description: "Draft release notes from merged pull requests. (project)", argumentHint: "[since tag]" },
  { name: "compact", description: "Free up context by summarizing the conversation so far", argumentHint: "<optional custom summarization instructions>" },
  { name: "init", description: "Initialize a new CLAUDE.md file with codebase documentation" },
];
const SIM_FILES = ["README.md", "package.json", "AGENTS.md", "src/index.ts", "src/app.tsx", "src/components/Button.tsx", "src/components/Composer.tsx", "src/lib/format.ts", "docs/architecture.md"];
const SIM_CODEX_MODELS = [
  { model: "gpt-6-sol", name: "Sim GPT-6 Sol", description: "The thorough one", efforts: ["low", "medium", "high", "xhigh"] },
  { model: "gpt-6.2-sol", name: "Sim GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh"] },
  { model: "gpt-6-luna", name: "Sim GPT-6 Luna", description: "The quick one", efforts: ["low", "medium"] },
];

const SIM_MODELS = [
  { model: "default", name: "Default (recommended)", description: "Sim Opus 1", resolved: "sim-opus-1", efforts: SIM_EFFORTS },
  { model: "opus", name: "Sim Opus 1", description: "The thorough one", resolved: "sim-opus-1", efforts: SIM_EFFORTS },
  { model: "haiku", name: "Sim Haiku 1", description: "The quick one", resolved: "sim-haiku-1", efforts: SIM_EFFORTS },
];

/** One `call` from the server (the Files tab), answered with its `ret` on the socket it came on. */
function answerCall(sock, msg) {
  const reply = (body) => sock.readyState === 1 && sock.send(JSON.stringify({ t: "ret", id: msg.id, ...body }));
  try {
    reply({ ok: true, result: workspaceCall(msg.op, msg.args ?? {}) });
  } catch (e) {
    reply({ ok: false, error: { code: e.code ?? "failed", message: e.message } });
  }
}

// ---- the Files tab's calls (infra/bridge/src/workspace.ts), answered from memory: the session's repository plus a second clone,
// so the repository chooser shows. Saves stick for the life of this process.
let simRepo = null; // the configured repo's owner/name
const simText = (path) =>
  path.endsWith(".md")
    ? `# ${path.split("/").pop().replace(/\.md$/, "")}\n\nA simulated file in the sandbox.\n`
    : path.endsWith(".json")
      ? `{\n  "name": "sim",\n  "private": true\n}\n`
      : `// ${path}\nexport function hello(name: string) {\n  return \`Hello, \${name}\`\n}\n`;
const simTrees = new Map();
function simTree(root) {
  if (!simTrees.has(root)) {
    const paths = root === "sim/notes" ? ["README.md", "notes/ideas.md", "notes/todo.md"] : [...SIM_FILES, "assets/logo.png"];
    simTrees.set(root, new Map(paths.map((p) => [p, p.endsWith(".png") ? null : simText(p)])));
  }
  return simTrees.get(root);
}
const simSha = (s) => createHash("sha256").update(s).digest("hex");
const callError = (code, message) => Object.assign(new Error(message), { code });
// A file the agent linked in a message (`fs.open`): the repository's files by relative path, and any image under /tmp drawn as a
// small card; everything else is not in the sandbox.
const SIM_SHOT = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270"><rect width="480" height="270" fill="#f2f2f2"/><rect x="40" y="40" width="400" height="190" rx="12" fill="#fff"/><rect x="64" y="70" width="180" height="16" rx="4" fill="#3b6be8"/><rect x="64" y="104" width="320" height="10" rx="4" fill="#d4d4d4"/><rect x="64" y="126" width="280" height="10" rx="4" fill="#d4d4d4"/><rect x="64" y="176" width="96" height="28" rx="6" fill="#171717"/></svg>`;
function openCall(path) {
  if (typeof path !== "string" || !path || path.split("/").includes("..")) throw callError("invalid", "Not a file path.");
  if (/(^|\/)\.env(\.[^/]*)?$/.test(path) && !path.endsWith(".example")) throw callError("invalid", "That file may hold secrets, so it does not open here.");
  if (path.startsWith("/tmp/") && /\.(png|jpe?g|gif|webp|svg)$/i.test(path))
    return { path, kind: "image", mime: "image/svg+xml", data: Buffer.from(SIM_SHOT).toString("base64"), size: SIM_SHOT.length };
  const text = simRepo && !path.startsWith("/") ? simTree(simRepo).get(path) : undefined;
  if (text === undefined) throw callError("not_found", `${path} is not in the sandbox.`);
  if (text === null) return { path, kind: "binary", size: 2048 };
  return { path, kind: "text", contents: text, size: Buffer.byteLength(text) };
}

function workspaceCall(op, args) {
  if (op === "fs.open") return openCall(args.path);
  const roots = [...(simRepo ? [{ id: simRepo, name: simRepo, branch: "dorks/sim", primary: true }] : []), { id: "sim/notes", name: "sim/notes", branch: "main", primary: false }];
  if (op === "fs.roots") return { roots };
  if (op === "fs.changes") {
    if (!simRepo) throw callError("not_found", "The session has no repository yet.");
    const patch = "diff --git a/src/app.tsx b/src/app.tsx\n--- a/src/app.tsx\n+++ b/src/app.tsx\n@@ -1,3 +1,4 @@\n import { render } from './render'\n-render('old')\n+render('new')\n+export {}\n \n";
    return { root: simRepo, truncated: false, files: [{ path: "src/app.tsx", additions: 2, deletions: 1, patch }] };
  }
  if (!roots.some((r) => r.id === args.root)) throw callError("not_found", "That repository is not in this sandbox.");
  const files = simTree(args.root);
  if (op === "fs.tree") return { root: args.root, paths: [...files.keys()], truncated: false, status: args.root === simRepo ? [{ path: "src/app.tsx", status: "modified" }] : [] };
  if (!files.has(args.path)) throw callError("not_found", "That file is not there any more.");
  const text = files.get(args.path);
  if (op === "fs.read")
    return text === null
      ? { root: args.root, path: args.path, kind: "binary", size: 2048 }
      : { root: args.root, path: args.path, kind: "text", contents: text, sha: simSha(text), size: Buffer.byteLength(text) };
  if (op === "fs.write") {
    if (text === null) throw callError("invalid", "Not a text file.");
    if (args.sha && args.sha !== simSha(text)) throw callError("conflict", "The file changed in the sandbox since you opened it.");
    files.set(args.path, args.contents);
    return { sha: simSha(args.contents), size: Buffer.byteLength(args.contents) };
  }
  throw callError("invalid", `unknown call: ${op}`);
}

async function runTurn(text) {
  const n = bseq;
  const mid = `m${n}`;
  ev({ type: "stream_event", event: { type: "message_start", message: { id: mid } } });
  aborted = false;
  for (let i = 0; i < DELTAS && !aborted; i++) {
    ev({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `w${i} ` } } });
    await sleep(DELTA_GAP_MS);
  }
  if (aborted) {
    // like the CLI after an interrupt control_request: an error result, then idle
    ev({ type: "result", subtype: "error_during_execution", duration_ms: 5, is_error: true, result: "interrupted" });
    ev({ type: "system", subtype: "session_state_changed", state: "idle" });
    return void (await flushNow());
  }
  ev({
    type: "assistant",
    message: {
      id: mid,
      content: [
        { type: "text", text: `Done: ${text}` },
        { type: "tool_use", id: `t${n}`, name: "Bash", input: { command: "git push" } },
      ],
    },
  });
  ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${n}`, content: "ok" }] } });
  ev({ type: "assistant", message: { id: `${mid}f`, content: [{ type: "text", text: `Finished: ${text}. Pushed the branch; nothing else is pending.` }] } });
  ev({ type: "result", duration_ms: DELTAS * DELTA_GAP_MS, is_error: false });
  ev({ type: "system", subtype: "session_state_changed", state: "idle" });
  await flushNow();
}

/** The model the agent says it runs, and its model list: Codex reports the ChatGPT plan's (`model/list`), Claude its `initialize` list. */
function agentModels(cfg) {
  if (cfg.provider === "codex") return { running: cfg.codexModel?.model ?? "gpt-6-sol", frame: { t: "agent_models", models: SIM_CODEX_MODELS, effort: cfg.codexModel?.effort ?? "high" } };
  return { running: SIM_MODELS.find((m) => m.model === (cfg.model ?? "default"))?.resolved ?? cfg.model, frame: { t: "agent_models", models: SIM_MODELS, effort: cfg.effort ?? null } };
}

async function configure(cid) {
  const cfg = await client.action("configure");
  if (!cfg) return log("configure refused (the backend recorded why)");
  log("configure: repo", cfg.repo?.fullName ?? "(none)", "branch", cfg.repo?.branch, "resume", cfg.resumeSessionId, "env keys", Object.keys(cfg.env).join(","), "gh token", cfg.ghToken ? "yes" : "no");
  sessionId = cfg.resumeSessionId ?? `sim-session-${Date.now()}`; // a real bridge: `claude --resume <id>` when set
  const models = agentModels(cfg);
  ev({ type: "system", subtype: "init", session_id: sessionId, model: models.running });
  queue.push({ t: "ack", id: cid }, { t: "ready" });
  // The real bridge asks Haiku (or a light Codex model) for this; the sim names the dork after the first few words.
  if (cfg.nameFrom) queue.push({ t: "title", text: `Sim: ${cfg.nameFrom.replace(/\s+/g, " ").trim().split(" ").slice(0, 5).join(" ")}`.slice(0, 120) });
  queue.push(models.frame);
  // Claude reports its commands and skills; Codex its skills (skills/list).
  if (cfg.provider === "claude" || cfg.provider === "codex" || !cfg.provider) queue.push({ t: "agent_commands", commands: SIM_COMMANDS });
  if (cfg.repo) queue.push({ t: "files", paths: SIM_FILES, truncated: false });
  simRepo = cfg.repo?.fullName ?? null;
  return void flushNow();
}

/** Acks a message-carrying command and runs its turn once, however often it is redelivered. */
async function turnOnce(f, label, text) {
  await sendNow({ t: "ack", id: f.id });
  if (seenMsg.has(f.id)) return;
  seenMsg.add(f.id);
  log(label);
  return runTurn(text);
}

const commands = {
  fetch_configure: (f, cid) => configure(cid),
  user_message: (f) => turnOnce(f, `message: ${f.text}`, f.text),
  // autonomy digest (CI failed, review, conflict...): the real bridge writes it to Claude as one user turn
  notify: (f) => turnOnce(f, `notify: ${(f.kinds ?? []).join(",") || "-"}`, `notify ${(f.kinds ?? []).join(",")}`),
  interrupt: (f, cid) => {
    log("interrupt");
    aborted = true;
    return void sendNow({ t: "ack", id: cid });
  },
  flush: async (f, cid) => {
    log("flush");
    await flushNow();
    return void sendNow({ t: "ack", id: cid }).then(() => sendNow({ t: "flushed", cid }));
  },
  fetch_gh_token: async (f, cid) => {
    const r = await client.action("gh_token");
    log("gh token refreshed:", r ? "ok" : "failed");
    return void sendNow({ t: "ack", id: cid });
  },
};

async function onCommand({ cid, frame: f }) {
  if (handled.has(cid)) return;
  handled.add(cid);
  return commands[f.t]?.(f, cid);
}

try {
  const hello = await client.mutation("connect");
  bseq = Math.max(bseq, hello.afterBridgeSeq); // a fresh box restarts at 0 but must continue the stored numbering
  log("connected, numbering from", bseq + 1);
} catch (e) {
  log("connect refused:", String(e.data?.code ?? e.message).slice(0, 60));
  process.exit(0);
}
client.onUpdate((cmds) => {
  for (const c of cmds) onCommand(c).catch((e) => log("command failed:", String(e.message).slice(0, 120)));
});
setInterval(() => client.mutation("heartbeat").catch(() => {}), HEARTBEAT_MS).unref();
process.on("SIGTERM", async () => {
  await Promise.race([flushNow(), wait(2000)]);
  process.exit(0);
}); // bounded: a backend that is down must not make the sim unkillable
