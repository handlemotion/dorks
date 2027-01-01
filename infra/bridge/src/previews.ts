import { verificationRun, type CrewRole, type VerificationRun } from "@dorks/shared";
import { noteShared } from "./fresh-shots";
import { callBackend } from "./prs";
import type { PreviewProxies } from "./preview-proxy";
import { errTag, type Log } from "./redact";
import { RpcError, type RpcMethods } from "./rpc";
import { SIMULATOR_ACTIONS, SIMULATOR_WAIT_MS } from "./simulator";
import type { Transport } from "./transport";
import type { EndedRun } from "./verify";

// `preview.show`: the agent's dev server is up (the `preview_show` MCP tool). The bridge puts its preview proxy in front of the port
// (preview-proxy.ts: the page gets the element picker's overlay and loads in a frame), the backend hosts the proxy's port through the
// box provider and keeps the URL on the dork, where the owner's Artifacts shows it as a running preview.

/** How long a file's upload may take; the tool waits a little longer. */
export const FILE_SHARE_MS = 125_000;

export type ShownPreview = { port: number; url: string; title?: string };

/** How a finished or aborted candidate run ended, for the gates: a pass, else blocked or failed with the first reason it gives. */
export function endedRun(run: VerificationRun, repo?: string): EndedRun {
  if (run.verdict === "success") return { id: run.id, outcome: "passed" };
  const off = run.observations?.find((o) => o.outcome !== "passed");
  const reason = (run.error ?? off?.observed ?? "The verification stopped before its checks.").replace(/\s+/g, " ").trim().slice(0, 600);
  return { id: run.id, outcome: run.verdict === "failure" ? "failed" : "blocked", reason, ...(repo ? { repo } : {}) };
}

/** Ports the box provider uses itself (Boat: SSH, the desktop stream, its agents); the server refuses them too. */
const reserved = (port: number) => [22, 6080, 8090, 8911].includes(port) || (port >= 47984 && port <= 48010);

export function previewMethods(
  t: Transport,
  log: Log,
  /** The crew role, the agent and the machine (which tools its MCP server lists: secret_run only for agents without hooks, simulators only on Linux). */
  crew: () => { role: CrewRole | null; provider?: string; runtime?: "linux" | "mac" | "local" } = () => ({ role: null }),
  proxies?: PreviewProxies,
  on: {
    /** A screenshot went to the chat: the live-test record stamps the trees as shown (verify.ts). */
    shared?: () => void;
    /** A port opened in the user's Artifacts: the Stop hook asks for its URL in a visual answer (hooks.ts). */
    shown?: (p: ShownPreview, opts: { localhost: boolean }) => void;
    /** Artifacts still lists this port; one taken down when its server ended has to be shown again, also with `reuse`. */
    listed?: (port: number) => boolean;
    verified?: (repo: string, tree: string, masked: boolean) => Promise<void>;
    /** A candidate verification ended, passed or not: the gates ask for another run after one that did not pass (verify.ts). */
    ended?: (run: EndedRun) => void;
    /** A crew call answered: pr_status's answer is what the Stop hook checks PR claims against (pr-facts.ts). */
    crew?: (result: unknown) => void;
    /** The agent will sleep until a run ends: this turn stops on purpose, mid-task (hooks.ts). */
    waiting?: () => void;
  } = {},
): RpcMethods {
  const shown = new Map<number, ShownPreview>();
  return {
    // `crew.role`: which crew tools (docs/crew.md) and agent-specific tools the in-box MCP server lists. Answered here from the last configure.
    "crew.role": () => crew(),
    // `crew`: a crew tool call. The server checks the tool against this dork's role and scopes every id to its crew; this only forwards.
    crew: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (typeof p.tool !== "string") throw new RpcError("invalid", "tool is required");
      const r = await callBackend(t, log, () => t.crew({ tool: p.tool, args: p.args ?? {} }), true);
      on.crew?.(r);
      return r;
    },
    "preview.show": async (params) => {
      const p = (params ?? {}) as { port?: unknown; title?: unknown; localhost?: unknown; reuse?: unknown };
      if (typeof p.port !== "number" || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) throw new RpcError("invalid", "port must be an integer from 1 to 65535");
      const title = typeof p.title === "string" && p.title.trim() ? p.title.trim() : undefined;
      const port = p.port;
      // `reuse`: screenshot_share opening the page it rendered; a port this bridge already showed keeps its URL.
      const open = p.reuse === true && (on.listed?.(port) ?? true) ? shown.get(port) : undefined;
      if (open) return open;
      let via: number | undefined;
      if (proxies && !reserved(port)) {
        try {
          via = await proxies.forTarget(port);
        } catch (e) {
          log("preview proxy failed, hosting the port directly:", errTag(e)); // the preview still works, without the picker
        }
      }
      const r = await callBackend(t, log, () => t.showPreview(port, { title, localhost: p.localhost === true, ...(via ? { via } : {}) }), true);
      shown.set(port, r);
      proxies?.setTitle(port, title);
      on.shown?.(r, { localhost: p.localhost === true });
      return r;
    },
    // `job`: the job_* MCP tools (docs/automations.md, "Standing jobs"). The server scopes every call to this dork's own jobs.
    job: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["list", "create", "update", "delete"].includes(p.action as string)) throw new RpcError("invalid", "unknown job action");
      return callBackend(t, log, () => t.job(p), true);
    },
    // `self`: the self_* MCP tools (docs/self-config.md). The server scopes every call to this dork and asks the owner where it must.
    self: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["get", "update", "skill", "connection"].includes(p.action as string)) throw new RpcError("invalid", "unknown self action");
      return callBackend(t, log, () => t.self(p), true);
    },
    // `comment`: the comment_* MCP tools. The server checks everything and scopes it to this dork; this only forwards.
    comment: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["list", "reply", "resolve"].includes(p.action as string)) throw new RpcError("invalid", "unknown comment action");
      return callBackend(t, log, () => t.comment(p), true);
    },
    // `simulator`: the simulator_* MCP tools (docs/mac-workers.md). The Worker holds the Run Cloud key, checks the worker may lease and meters it.
    simulator: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!SIMULATOR_ACTIONS.includes(p.action as string)) throw new RpcError("invalid", `action must be one of ${SIMULATOR_ACTIONS.join(", ")}`);
      return callBackend(t, log, () => t.simulator(p), true, SIMULATOR_WAIT_MS);
    },
    // `run.wait`: the run_wait MCP tool. The Worker keeps the wait and wakes this worker; this only forwards.
    "run.wait": async (params) => {
      const r = await callBackend(t, log, () => t.runWait((params ?? {}) as Record<string, unknown>), true);
      if ((r as { waiting?: boolean }).waiting) on.waiting?.();
      return r;
    },
    // `wait.op`: the wait_for / wait_list / wait_cancel MCP tools. The Worker keeps durable waits and wakes this worker.
    "wait.op": async (params) => {
      const r = await callBackend(t, log, () => t.wait((params ?? {}) as Record<string, unknown>), true);
      if ((r as { waiting?: boolean }).waiting) on.waiting?.();
      return r;
    },
    // `feedback`: the feedback_send MCP tool (docs/feedback.md). The server validates, scrubs and files the issue; this only forwards.
    feedback: async (params) => callBackend(t, log, () => t.feedback((params ?? {}) as Record<string, unknown>), true),
    // `ship`: the ship_verify MCP tool. The server finds the ship waiting for a check and records it; this only forwards.
    ship: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (p.action !== "verify") throw new RpcError("invalid", "unknown ship action");
      return callBackend(t, log, () => t.ship(p), true);
    },
    // `telemetry`: the telemetry_query MCP tool. The server forces this box's own Sentry environment; this only forwards.
    telemetry: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["errors", "spans", "p95", "usage"].includes(p.kind as string)) throw new RpcError("invalid", "kind must be errors, spans, p95 or usage");
      return callBackend(t, log, () => t.telemetry(p), true);
    },
    // `debug`: the debug_* MCP tools (docs/debugging.md). The server resolves the debug ID, reads the box provider and scrubs secrets.
    debug: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["inspect", "logs", "transcript"].includes(p.action as string)) throw new RpcError("invalid", "action must be inspect, logs or transcript");
      return callBackend(t, log, () => t.debug(p), true);
    },
    // The Worker owns each candidate run and publishes its evidence.
    verification_candidate: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["start", "progress", "finish", "abort", "get"].includes(p.action as string)) throw new RpcError("invalid", "unknown verification action");
      const { repoDir, tree, sessionEnded, ...wire } = p;
      const result = await callBackend(t, log, () => t.verification(wire), true);
      const run = p.action === "finish" || p.action === "abort" ? verificationRun.safeParse(result) : null;
      if (run?.success && run.data.status !== "running") {
        if (run.data.verdict === "success" && typeof repoDir === "string" && typeof tree === "string") {
          await on.verified?.(repoDir, tree, run.data.steps[0]?.detail === "Fresh masked data").catch(() => {});
        }
        // A run stopped because the agent's session ended says nothing about the change.
        if (sessionEnded !== true) on.ended?.(endedRun(run.data, typeof repoDir === "string" ? repoDir : undefined));
      }
      return result;
    },
    // `build`: the machine_* MCP tools. The server validates everything and scopes it to this dork's build; this only forwards.
    build: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (!["get", "draft", "run", "logs", "submit"].includes(p.action as string)) throw new RpcError("invalid", "unknown build action");
      return callBackend(t, log, () => t.build(p), true);
    },
    // `local`: the local_* MCP tools (docs/local-access.md). The owner decides in the app; the server checks and runs everything.
    local: async (params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (p.action !== "request" && p.action !== "wait") throw new RpcError("invalid", "unknown local action");
      return callBackend(t, log, () => t.local(p), true);
    },
    // `image.share`: a screenshot from the `screenshot_share` MCP tool, already read and checked in the agent's process.
    "image.share": async (params) => {
      const p = (params ?? {}) as { data?: unknown; caption?: unknown };
      if (typeof p.data !== "string" || !p.data) throw new RpcError("invalid", "data must be a base64 image");
      const caption = typeof p.caption === "string" && p.caption.trim() ? p.caption.trim() : undefined;
      const shared = await callBackend(t, log, () => t.shareImage(p.data as string, caption), true);
      noteShared(shared.id); // so the Stop hook can tell a screenshot older than the last change (fresh-shots.ts)
      on.shared?.();
      return shared;
    },
    // `file.share`: the `file_share` MCP tool's file, read in the agent's process (this one may see files the agent cannot).
    "file.share": async (params) => {
      const p = (params ?? {}) as { name?: unknown; data?: unknown };
      if (typeof p.name !== "string" || typeof p.data !== "string" || !p.data) throw new RpcError("invalid", "name and base64 data are required");
      const bytes = Uint8Array.from(Buffer.from(p.data, "base64"));
      return callBackend(t, log, () => t.shareFile(p.name as string, bytes), true, FILE_SHARE_MS);
    },
    // `link.share`: the `link_share` MCP tool's link, read into a card by the backend (dorks-cloud src/runtime/linkCards.ts).
    "link.share": async (params) => {
      const url = (params as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) throw new RpcError("invalid", "url must be an http(s) URL");
      return callBackend(t, log, () => t.shareLink(url.trim()), true);
    },
  };
}
