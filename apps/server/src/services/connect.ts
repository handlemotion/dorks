import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { nscTokenCreateArgs, parseNamespaceToken } from "@dorks/core/namespace";
import { fail, type App } from "../app";
import { cloudAccount } from "./cloudAccount";
import { runCommand, type Outcome } from "./local";

// Connect flows (docs/connect.md): a provider's credential made on this computer and saved straight into Settings › Connections of a
// Dorks Cloud workspace, so the value never passes through a chat or a model. A dork (or the Connections page) asks for one through
// dorks-cloud, which reaches this server over the relay as this computer's owner; the flow runs here, in the owner's login shell, and
// answers only with where it is ("Waiting for you to approve Namespace in the browser"), never with the credential.
//
//   namespace: install nsc when it is missing, nsc login (the browser opens for the owner to approve), nsc token create with the
//              instance grant Mac workers need, then PUT the token and the region to the workspace's settings.
//   runcloud:  Run Cloud has no CLI: open its dashboard in the browser and wait for the owner to paste the key into Settings ›
//              Connections (the field they already have); the flow ends when the workspace holds one.

export type ConnectProvider = "namespace" | "runcloud";
export const CONNECT_PROVIDERS: readonly ConnectProvider[] = ["namespace", "runcloud"];
export type ConnectStatus = "running" | "waiting" | "done" | "failed";

export interface ConnectView {
  id: string;
  provider: ConnectProvider;
  status: ConnectStatus;
  /** What it is doing, or waiting for, in a few words. */
  step: string;
  /** Why it failed. */
  error?: string;
}

/** The side effects a flow has: commands in the owner's login shell, opening a URL, and the workspace's settings. Replaced in tests. */
export interface ConnectHost {
  run(command: string, timeoutMs: number): Promise<Outcome>;
  open(url: string): Promise<void>;
  /** PUTs settings to the workspace as the signed-in account; throws with the cloud's message when refused. */
  putSettings(orgId: string, patch: Record<string, string>): Promise<void>;
  /** Whether the workspace holds a Run Cloud key now. */
  hasRuncloudKey(orgId: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
}

const shq = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const LOGIN_MS = 10 * 60_000;
const INSTALL_MS = 5 * 60_000;
const PASTE_WAIT_MS = 15 * 60_000;
const RUNCLOUD_URL = "https://run.cloud/login";
const KEEP_MS = 30 * 60_000;
const MAX_FLOWS = 20;

const flows = new WeakMap<App, Map<string, { view: ConnectView; org: string; at: number }>>();
const flowsOf = (app: App) => {
  let m = flows.get(app);
  if (!m) flows.set(app, (m = new Map()));
  return m;
};

function hostOf(app: App): ConnectHost {
  return {
    run: (command, timeoutMs) => runCommand(command, homedir(), timeoutMs, process.env, { interactive: true }),
    open: async (url) => {
      const r = await runCommand(`${process.platform === "darwin" ? "open" : "xdg-open"} ${shq(url)}`, homedir(), 15_000, process.env, { interactive: true });
      if (!r.ok) throw new Error("Could not open the browser");
    },
    putSettings: async (orgId, patch) => {
      const res = await cloudAccount.request(app, `/v1/orgs/${encodeURIComponent(orgId)}/api/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string }; message?: string } | null;
        throw new Error(j?.error?.message ?? j?.message ?? `Dorks Cloud refused it (${res.status})`);
      }
    },
    hasRuncloudKey: async (orgId) => {
      const res = await cloudAccount.request(app, `/v1/orgs/${encodeURIComponent(orgId)}/api/settings`, { method: "GET" });
      return res.ok && ((await res.json().catch(() => null)) as { runcloudKey?: boolean } | null)?.runcloudKey === true;
    },
    sleep: (ms) => app.sleep(ms),
  };
}

/** The first line of a failed command's output, never more: a token must not travel in an error. */
const why = (r: Outcome, token?: string) => {
  const line =
    (r.error ?? r.output ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? "it failed";
  return (token ? line.split(token).join("[redacted]") : line).slice(0, 200);
};

/** Finds nsc: on the login shell's PATH, or where Namespace's installer and Homebrew put it. */
const FIND_NSC = 'command -v nsc || ls "$HOME/.ns/bin/nsc" /opt/homebrew/bin/nsc /usr/local/bin/nsc 2>/dev/null | head -n 1';

async function namespaceFlow(host: ConnectHost, orgId: string, region: string, set: (step: string, status?: ConnectStatus) => void) {
  set("Looking for nsc");
  let nsc = (await host.run(FIND_NSC, 20_000)).output?.trim().split("\n")[0] ?? "";
  if (!nsc) {
    set("Installing nsc");
    const install = await host.run("if command -v brew >/dev/null 2>&1; then brew install namespacelabs/namespace/nsc; else curl -fsSL https://get.namespace.so/cloud/install.sh | sh; fi", INSTALL_MS);
    if (!install.ok) throw new Error(`Could not install nsc: ${why(install)}`);
    nsc = (await host.run(FIND_NSC, 20_000)).output?.trim().split("\n")[0] ?? "";
    if (!nsc) throw new Error("nsc installed but was not found afterwards");
  }
  const q = shq(nsc);
  set("Checking the Namespace login");
  const login = await host.run(`${q} auth check-login`, 30_000);
  if (!login.ok) {
    set("Waiting for you to approve Namespace in your browser", "waiting");
    const r = await host.run(`${q} login`, LOGIN_MS);
    if (!r.ok) throw new Error(`Namespace login did not finish: ${why(r)}`);
  }
  set("Creating the token");
  const name = `dorks-mac-workers-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;
  const made = await host.run(`${q} ${nscTokenCreateArgs(name).map(shq).join(" ")}`, 60_000);
  // `--output token` prints {"bearer_token": "..."} over several lines, not the bare token: its last line is "}".
  const token = made.ok ? parseNamespaceToken(made.output ?? "") : null;
  if (!token) throw new Error(`Could not create a token: ${why(made)}`);
  set("Saving it to Settings");
  try {
    await host.putSettings(orgId, { namespaceToken: token, namespaceRegion: region });
  } catch (e) {
    throw new Error((e instanceof Error ? e.message : "Dorks Cloud refused the token").split(token).join("[redacted]").slice(0, 200));
  }
}

async function runcloudFlow(host: ConnectHost, orgId: string, set: (step: string, status?: ConnectStatus) => void) {
  set("Opening the Run Cloud dashboard");
  await host.open(RUNCLOUD_URL);
  set("Create an API key there, then paste it in Settings › Connections › iOS Simulators", "waiting");
  for (let waited = 0; waited < PASTE_WAIT_MS; waited += 5_000) {
    if (await host.hasRuncloudKey(orgId).catch(() => false)) return;
    await host.sleep(5_000);
  }
  throw new Error("No Run Cloud key was saved in 15 minutes");
}

/**
 * Starts a flow for a workspace and returns at once; `connectView` says how it is going. One flow per provider and workspace at a time:
 * asking again while one runs returns it.
 */
export function startConnect(app: App, args: Record<string, unknown>, host: ConnectHost = hostOf(app)): ConnectView {
  const provider = args.provider;
  if (typeof provider !== "string" || !CONNECT_PROVIDERS.includes(provider as ConnectProvider)) fail("invalid", "provider must be namespace or runcloud");
  const orgId = args.orgId;
  if (typeof orgId !== "string" || !/^[\w-]{1,64}$/.test(orgId)) fail("invalid", "orgId is the workspace to save the connection in");
  const region = typeof args.region === "string" && args.region.trim() ? args.region.trim() : "us";
  if (!/^[a-z0-9-]{1,32}$/.test(region)) fail("invalid", "region must be like us or eu");
  const all = flowsOf(app);
  for (const [id, f] of all) if (app.now() - f.at > KEEP_MS && (f.view.status === "done" || f.view.status === "failed")) all.delete(id);
  for (const f of all.values()) if (f.view.provider === provider && (f.view.status === "running" || f.view.status === "waiting") && f.org === orgId) return { ...f.view };
  if (all.size >= MAX_FLOWS) fail("rate_limited", "Too many connect flows are open");
  const view: ConnectView = { id: randomUUID(), provider: provider as ConnectProvider, status: "running", step: "Starting" };
  all.set(view.id, { view, org: orgId, at: app.now() });
  const set = (step: string, status: ConnectStatus = "running") => {
    view.step = step;
    view.status = status;
  };
  void (provider === "namespace" ? namespaceFlow(host, orgId, region, set) : runcloudFlow(host, orgId, set))
    .then(() => set("Connected", "done"))
    .catch((e: unknown) => {
      view.status = "failed";
      view.step = "Stopped";
      view.error = (e instanceof Error ? e.message : "it failed").slice(0, 200);
    });
  return connectView(app, view.id)!;
}

/** A flow as the cloud and the Connections page see it: where it is, never a credential. */
export function connectView(app: App, id: string): ConnectView | null {
  const f = flowsOf(app).get(id);
  if (!f) return null;
  const { id: i, provider, status, step, error } = f.view;
  return { id: i, provider, status, step, ...(error ? { error } : {}) };
}
