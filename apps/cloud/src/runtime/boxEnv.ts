/**
 * A cloud session's sandbox environment, set at create (handlemotion/dorks docs/env.md): the bridge's identity, and the s2 transport
 * with this Worker's URL. Without `DORKS_TRANSPORT=s2` the bridge starts on the WebSocket transport and waits for a server to dial
 * it, which nothing does for a cloud org: the session never leaves `creating`. User secrets still arrive only in `configure`.
 */
export function boxEnv(opts: { sessionId: string; bridgeSecret: string; workerUrl: string | undefined }): Record<string, string> {
  const workerUrl = opts.workerUrl?.replace(/\/+$/, "");
  if (!workerUrl || !/^https?:\/\//.test(workerUrl)) throw new Error("BETTER_AUTH_URL (the Worker's public URL) is not set: a sandbox's bridge could not reach it");
  return { DORK_ID: opts.sessionId, BRIDGE_PORT: "4748", BRIDGE_SECRET: opts.bridgeSecret, DORKS_TRANSPORT: "s2", DORKS_WORKER_URL: workerUrl };
}
