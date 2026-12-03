// Every GitHub read the Worker makes with an installation's tokens goes through that installation's gate: one Durable Object per
// installation (`idFromName(installation id)`), so the whole Worker shares one view of the installation's hourly budget, one token
// per repository (held in memory, never stored) and one ETag cache. Why and how: src/github/gateCore.ts. Writes (merges, check runs,
// comments) do not go through it.
import { DurableObject } from "cloudflare:workers";
import { GithubAppError, installationFor, mintForInstallation, type GithubAppEnv } from "./app";
import { GateCore, type GateRead, type GateStore, type Priority, type RateState } from "./gateCore";

export type { GateRead, Priority } from "./gateCore";

function sqliteStore(sql: SqlStorage): GateStore {
  sql.exec("create table if not exists cache (path text primary key, etag text not null, body text not null, at integer not null)");
  sql.exec("create table if not exists rate (id integer primary key check (id = 1), state text not null)");
  return {
    cached: (path) => sql.exec<{ etag: string; body: string }>("select etag, body from cache where path = ?", path).toArray()[0] ?? null,
    save: (path, etag, body, now) => void sql.exec("insert or replace into cache (path, etag, body, at) values (?, ?, ?, ?)", path, etag, body, now),
    touch: (path, now) => void sql.exec("update cache set at = ? where path = ?", now, path),
    rate: () => {
      const row = sql.exec<{ state: string }>("select state from rate where id = 1").toArray()[0];
      return row ? (JSON.parse(row.state) as RateState) : null;
    },
    setRate: (r) => void sql.exec("insert or replace into rate (id, state) values (1, ?)", JSON.stringify(r)),
    prune: (before) => void sql.exec("delete from cache where at < ?", before),
  };
}

export class GithubGate extends DurableObject<GithubAppEnv> {
  private core: GateCore | undefined;
  private installation: number | undefined;

  /** `installation` names this object's installation (the id it was addressed by). */
  async read(installation: number, repo: string, path: string, priority: Priority): Promise<GateRead> {
    if (this.installation !== undefined && this.installation !== installation) throw new Error("this gate belongs to another installation");
    this.installation = installation;
    this.core ??= new GateCore(
      sqliteStore(this.ctx.storage.sql),
      (r) => mintForInstallation(this.env, installation, r.split("/")[1], AbortSignal.timeout(10_000)),
      (this.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, ""),
    );
    return this.core.read(repo, path, priority);
  }
}

/**
 * Reads of `repo` (owner/name) with the org's installation that covers its owner, through that installation's gate. Throws
 * GithubAppError 404 when no installation of the org covers the owner.
 */
export async function githubReader(env: GithubAppEnv, orgId: string, repo: string, priority: Priority): Promise<(path: string) => Promise<GateRead>> {
  const installation = await installationFor(env, orgId, repo.split("/")[0] ?? "");
  if (installation === null) throw new GithubAppError(404, `Install the Dorks GitHub App on ${repo.split("/")[0]} first`);
  const gate = env.GITHUB_GATE.get(env.GITHUB_GATE.idFromName(String(installation)));
  return (path) => gate.read(installation, repo, path, priority);
}

/** "resets in 23 minutes": when a used-up budget lifts, for a message. */
export function resetsIn(until: number | undefined, now = Date.now()) {
  if (!until) return "";
  const min = Math.max(1, Math.ceil((until - now) / 60_000));
  return `It resets in ${min} minute${min === 1 ? "" : "s"}.`;
}
