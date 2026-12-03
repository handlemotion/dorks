import { RpcError, rpcCall } from "./rpc";

// Git and the gh shim request credentials over the box user's Unix socket. The token stays in memory.
// The backend's token can change under a running box (the owner signs gh in again, a cloud installation token expires after an hour,
// refreshing a personal GitHub grant revokes the token other boxes still hold), so the box asks for the current one every few
// minutes, and at once when GitHub refuses the one it has. A token git or gh would be refused never reaches them: before handing one
// out, the bridge asks GitHub whether it still accepts it (at most every VERIFY_MS) and fetches a fresh one if it does not. Git
// cannot retry a refused push by itself, so a refusal found only after the fact would always surface to the agent.
const TOKEN_CACHE_MS = 5 * 60_000;
/** After a refresh that could not reach the backend: keep the token we have and ask again this soon. */
const RETRY_MS = 30_000;
/** How long GitHub's word that it accepts a token is trusted before the token is handed out again. */
const VERIFY_MS = 15_000;
const VERIFY_TIMEOUT_MS = 4_000;

/**
 * Whether github.com accepts a token: false only on 401 (revoked, expired, never valid). Any other answer, or none, is true: a slow
 * or unreachable GitHub is no reason to withhold a token. `/rate_limit` does not count against the rate limit.
 */
export async function githubAccepts(token: string): Promise<boolean> {
  try {
    const r = await fetch("https://api.github.com/rate_limit", {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "dorks-bridge" },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    await r.body?.cancel();
    return r.status !== 401;
  } catch {
    return true;
  }
}

export class GithubToken {
  private token: string | null = null;
  private refreshAt = 0;
  private pending: Promise<string | null> | null = null;
  /** Configure has installed a credential: until then there is nothing to keep current. */
  private configured = false;
  /** The token GitHub last said it accepts, and when. */
  private verified: { token: string; at: number } | null = null;
  private verifying: Promise<string | null> | null = null;

  constructor(
    private allowedHosts: string[],
    private refresh?: () => Promise<string | null>,
    /** Whether GitHub accepts a token (githubAccepts); absent: tokens are handed out unchecked. */
    private accepts?: (token: string) => Promise<boolean>,
    private log: (...args: unknown[]) => void = () => {},
  ) {}

  set(t: string | null) {
    this.configured = true;
    this.pending = null;
    this.token = t || null;
    this.refreshAt = t ? Date.now() + TOKEN_CACHE_MS : 0;
  }

  /** GitHub refused the token (git's credential `erase`): the next request fetches a fresh one. */
  reject() {
    this.verified = null;
    if (this.refresh) this.refreshAt = 0;
  }

  /**
   * The token to hand to git or gh: the current one, once GitHub has said it accepts it. A refused token is replaced by the backend's
   * current one before anyone sees it. Concurrent requests share one check.
   */
  async usable(): Promise<string | null> {
    const token = await this.get();
    if (!token || !this.accepts || !this.refresh) return token;
    if (this.verified?.token === token && Date.now() - this.verified.at < VERIFY_MS) return token;
    if (this.verifying) return this.verifying;
    const verifying = this.verify(token).finally(() => {
      if (this.verifying === verifying) this.verifying = null;
    });
    return (this.verifying = verifying);
  }

  private async verify(token: string): Promise<string | null> {
    if (await this.accepts!(token)) {
      this.verified = { token, at: Date.now() };
      return token;
    }
    this.reject();
    const fresh = await this.get();
    // Never seen by GitHub yet: checked when it is next handed out, not now, so git's 15 s credential deadline holds.
    this.log(fresh && fresh !== token ? "github token: GitHub refused the cached token; handing out the backend's current one" : "github token: GitHub refused the token and the backend has no other");
    return fresh;
  }

  async get(): Promise<string | null> {
    if (!this.refresh || !this.configured || Date.now() < this.refreshAt) return this.token;
    // Share a refresh across concurrent Git and gh requests.
    if (this.pending) return this.pending;
    const pending = this.refresh().then(
      (token) => {
        // Configure may have installed a different credential while this refresh was in flight.
        if (this.pending === pending) this.set(token);
        return this.token;
      },
      () => {
        // The backend could not be reached: an unreachable server is no reason to drop a token that may still work.
        if (this.pending === pending) {
          this.pending = null;
          this.refreshAt = Date.now() + RETRY_MS;
        }
        return this.token;
      },
    );
    return (this.pending = pending);
  }

  /** `token.reject`: `{ host }`, sent by the credential helper when GitHub refused the token it gave. */
  rejectRpc = (params: unknown) => {
    const host = (params as { host?: unknown } | null)?.host;
    if (typeof host === "string" && this.allowedHosts.includes(host)) this.reject();
    return {};
  };

  /** The `token` RPC method: `{ host }` → `{ token }`, only for the hosts we hold a token for. */
  rpc = async (params: unknown): Promise<{ token: string }> => {
    const host = (params as { host?: unknown } | null)?.host;
    if (typeof host !== "string") throw new RpcError("invalid", "host must be a string");
    if (!this.allowedHosts.includes(host)) throw new RpcError("denied", "no credentials for this host");
    const token = await this.usable();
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
  if (op !== "get" && op !== "erase") return; // never store: there is nothing on disk
  let input = "";
  for await (const c of stdin) input += c;
  const kv = Object.fromEntries(
    input
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  // Git erases a credential the server refused: nothing to delete, but the bridge fetches a fresh token for the next attempt.
  if (op === "erase") return void (await rpcCall(sock, "token.reject", { host: kv.host ?? "" }).catch(() => null));
  // Any failure (bridge gone, host not ours) is an empty answer: git then tries its next helper or fails, as with no helper at all.
  const reply = await rpcCall<{ token: string }>(sock, "token", { host: kv.host ?? "" }).catch(() => null);
  if (reply?.token) stdout.write(`username=x-access-token\npassword=${reply.token}\n`);
}
