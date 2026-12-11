// Connect flows (handlemotion/dorks docs/connect.md): a provider's credential made on the owner's Mac and saved straight into
// Settings › Connections of a workspace, so it never passes through a chat or a model. The Worker only starts the flow on the Mac that
// is connected now (the relay, as that person: src/runtime/local.ts macRequest) and relays how it is going; the Mac runs the provider's
// CLI or opens its dashboard, and saves the result to this workspace's settings itself, with the owner's own session.
import { connectedMac, macRequest } from "./local";
import type { RuntimeEnv } from "./env";

export const CONNECT_PROVIDERS = ["namespace", "runcloud"] as const;
export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];
export const isConnectProvider = (v: unknown): v is ConnectProvider => typeof v === "string" && (CONNECT_PROVIDERS as readonly string[]).includes(v);

/** How a flow is going, as the Mac says it: where it is, never a credential. */
export type ConnectFlow = { id: string; provider: ConnectProvider; status: "running" | "waiting" | "done" | "failed"; step: string; error?: string };

export class ConnectError extends Error {
  constructor(
    readonly status: 400 | 404 | 412 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const NO_DESKTOP_CONNECT =
  "The Dorks desktop app is not connected, so the connection cannot be made on the Mac. Tell the owner in one short line to open Dorks on their Mac, signed in, then start it again.";

const asFlow = (json: unknown): ConnectFlow => {
  const f = json as Partial<ConnectFlow> | null;
  if (!f || typeof f.id !== "string" || !isConnectProvider(f.provider) || typeof f.status !== "string" || typeof f.step !== "string")
    throw new ConnectError(502, "failed", "The Mac answered with something unexpected");
  return { id: f.id, provider: f.provider, status: f.status, step: f.step, ...(f.error ? { error: String(f.error).slice(0, 200) } : {}) };
};

async function viaMac(env: RuntimeEnv, userId: string, method: "GET" | "POST", path: string, body?: object): Promise<ConnectFlow> {
  const macId = await connectedMac(env, userId);
  if (!macId) throw new ConnectError(412, "refused", NO_DESKTOP_CONNECT);
  const r = await macRequest(env, macId, method, path, body);
  if (r === "offline") throw new ConnectError(412, "refused", NO_DESKTOP_CONNECT);
  if (!r.ok) {
    const msg = ((r.json as { error?: { message?: string } } | null)?.error?.message ?? "").slice(0, 200);
    throw new ConnectError(r.status === 404 ? 404 : r.status === 400 ? 400 : 502, r.status === 404 ? "not_found" : "failed", msg || `The Mac refused it (${r.status})`);
  }
  return asFlow(r.json);
}

/** Starts (or returns the running) connect flow for `provider` on `userId`'s connected Mac, saving into workspace `orgId`. */
export const startConnect = (env: RuntimeEnv, userId: string, orgId: string, provider: ConnectProvider, region?: string) =>
  viaMac(env, userId, "POST", "/api/connect", { provider, orgId, ...(region ? { region } : {}) });

/** How a flow is going. */
export const connectStatus = (env: RuntimeEnv, userId: string, flowId: string) => {
  if (!/^[0-9a-f-]{36}$/.test(flowId)) throw new ConnectError(400, "invalid", "flowId is the id connect returned");
  return viaMac(env, userId, "GET", `/api/connect/${flowId}`);
};

/** The words a dork says it with. */
export function connectText(f: ConnectFlow): string {
  const where = f.provider === "namespace" ? "Namespace (Mac workers)" : "Run Cloud (iOS simulators)";
  if (f.status === "done") return `${where} is connected: the token was saved in Settings › Connections. You never see it.`;
  if (f.status === "failed") return `${where} did not connect: ${f.error ?? "it failed"}. Tell the owner in one short line; start it again once that is fixed.`;
  if (f.status === "waiting") return `${where}: ${f.step}. Waiting on the owner: tell them in one short line, then end your turn; call connect with flowId ${f.id} later to see it finish.`;
  return `${where}: ${f.step}. It runs on the owner's Mac; call connect with flowId ${f.id} to follow it.`;
}
