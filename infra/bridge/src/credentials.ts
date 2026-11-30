import { RpcError, rpcCall } from "./rpc";

// Git and the gh shim request credentials over the box user's Unix socket. The token stays in memory.
const CLOUD_TOKEN_CACHE_MS = 5 * 60_000;

export class GithubToken {
  private token: string | null = null;
  private refreshAt = 0;
  private pending: Promise<string | null> | null = null;

  constructor(
    private allowedHosts: string[],
    private refresh?: () => Promise<string | null>,
  ) {}

  set(t: string | null) {
    this.pending = null;
    this.token = t || null;
    this.refreshAt = t ? Date.now() + CLOUD_TOKEN_CACHE_MS : 0;
  }

  async get(): Promise<string | null> {
    if (!this.refresh || Date.now() < this.refreshAt) return this.token;
    // Cloud installation tokens expire after an hour. Share a refresh across concurrent Git and gh requests.
    if (this.pending) return this.pending;
    const pending = this.refresh()
      .catch(() => null)
      .then((token) => {
        // Configure may have installed a different credential while this refresh was in flight.
        if (this.pending === pending) this.set(token);
        return this.token;
      });
    return (this.pending = pending);
  }

  /** The `token` RPC method: `{ host }` → `{ token }`, only for the hosts we hold a token for. */
  rpc = async (params: unknown): Promise<{ token: string }> => {
    const host = (params as { host?: unknown } | null)?.host;
    if (typeof host !== "string") throw new RpcError("invalid", "host must be a string");
    if (!this.allowedHosts.includes(host)) throw new RpcError("denied", "no credentials for this host");
    const token = await this.get();
    if (!token) throw new RpcError("unavailable", "Dorks could not get a GitHub credential. Check the GitHub connection in Dorks settings.");
    return { token };
  };
}

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The value for `credential.helper`: git runs it through `sh`, appending the operation (`get`/`store`/`erase`). */
export function helperCommand(node: string, cli: string, sockPath: string) {
  return `!${shellQuote(node)} ${shellQuote(cli)} credential --sock ${shellQuote(sockPath)}`;
}

/** `dorks-bridge credential --sock <path> <get|store|erase>`: git's credential-helper protocol on stdin/stdout. */
export async function runCredentialHelper(sock: string, op: string, stdin: NodeJS.ReadableStream, stdout: NodeJS.WritableStream) {
  if (op !== "get") return; // never store or erase: there is nothing on disk
  let input = "";
  for await (const c of stdin) input += c;
  const kv = Object.fromEntries(
    input
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  // Any failure (bridge gone, host not ours) is an empty answer: git then tries its next helper or fails, as with no helper at all.
  const reply = await rpcCall<{ token: string }>(sock, "token", { host: kv.host ?? "" }).catch(() => null);
  if (reply?.token) stdout.write(`username=x-access-token\npassword=${reply.token}\n`);
}
