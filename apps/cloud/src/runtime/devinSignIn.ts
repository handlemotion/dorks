import { buildBoat } from "./buildRuns";
import { DEVIN_CREDENTIALS } from "./devin";
import type { RuntimeEnv } from "./env";
import { setSecret } from "./secrets";

const TTL = 15 * 60_000;
const ROOT = "/tmp/dorks-devin-auth";
const FILE = ROOT + "/data/devin/credentials.toml";
const VERSION = "3000.16.11";
const SCRIPT = `#!/bin/bash
set -eu
cd ${ROOT}
umask 077
mkdir bin home
printf '#!/bin/sh\\nprintf "%%s" "$1" > ${ROOT}/link\\n' > bin/xdg-open
chmod 700 bin/xdg-open
arch=$(uname -m)
case "$arch" in
  x86_64) sha=b63cb5a5f6e9fbd9405c97c5b3064c47fe6c86e5d3cab3e84b21538a36e893e8;;
  aarch64) sha=eb95587532582159881817e9e88487a01c9e8384240ccfe1636edc0dfe24c676;;
  *) exit 1;;
esac
curl -fsSL --max-time 90 "https://static.devin.ai/cli/${VERSION}/devin-${VERSION}-$arch-unknown-linux.tar.gz" -o devin.tgz
echo "$sha  devin.tgz" | sha256sum -c
tar -xzf devin.tgz bin/devin
rm devin.tgz
export HOME=$PWD/home XDG_DATA_HOME=$PWD/data XDG_CONFIG_HOME=$PWD/config
export BROWSER=$PWD/bin/xdg-open PATH="$PWD/bin:$PATH"
unset WINDSURF_API_KEY ACP_BACKEND
{ printf '%s\\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}'; sleep 0.3
  printf '%s\\n' '{"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":"devin-browser"}}'; sleep 900; } |
  timeout 900 bin/devin acp --process-model in-process >/dev/null 2>&1
`;

type Attempt = { org_id: string; attempt: string; box_id: string | null; url: string | null; finishing: number; created_at: number; boat_org?: string | null };
export class DevinSignInError extends Error {
  constructor(
    readonly status: 400 | 409 | 502,
    message: string,
  ) {
    super(message);
  }
}
const read = (env: RuntimeEnv, org: string) => env.DB.prepare("select * from devin_sign_ins where org_id = ?").bind(org).first<Attempt>();

function consent(value: string) {
  const url = new URL(value);
  const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
  if (
    url.origin !== "https://app.devin.ai" ||
    url.pathname !== "/auth/cli/continue" ||
    !url.searchParams.get("state") ||
    redirect.protocol !== "http:" ||
    redirect.hostname !== "127.0.0.1" ||
    !redirect.port ||
    redirect.pathname !== "/callback"
  )
    throw new DevinSignInError(502, "Devin returned an unexpected sign-in address.");
  return { url, redirect };
}

export function devinCallback(link: string, value: unknown) {
  if (typeof value !== "string" || value.length > 8192) throw new DevinSignInError(400, "Paste the whole address from your browser.");
  const { url, redirect } = consent(link);
  let pasted: URL;
  try {
    pasted = new URL(value.includes("://") ? value.trim() : "http://" + value.trim());
  } catch {
    throw new DevinSignInError(400, "Paste the whole address from your browser.");
  }
  if (pasted.origin !== redirect.origin || pasted.pathname !== redirect.pathname || !pasted.searchParams.get("code") || pasted.searchParams.get("state") !== url.searchParams.get("state"))
    throw new DevinSignInError(400, "That address does not match this Devin sign-in.");
  return redirect.origin + redirect.pathname + pasted.search;
}

/** Release a saved attempt after its sandbox is gone. Keep failed deletes for the next cron tick. */
async function drop(env: RuntimeEnv, row: Attempt) {
  if (row.box_id) await (await buildBoat(env, row.boat_org ?? row.org_id)).driver.deleteSandbox(row.box_id);
  await env.DB.prepare("delete from devin_sign_ins where org_id = ? and attempt = ?").bind(row.org_id, row.attempt).run();
}

export async function cancelDevinSignIn(env: RuntimeEnv, org: string) {
  const row = await read(env, org);
  if (row && !row.finishing) await drop(env, row);
}

export async function expireDevinSignIns(env: RuntimeEnv, now = Date.now()) {
  const rows = await env.DB.prepare("select * from devin_sign_ins where created_at < ? limit 20")
    .bind(now - TTL)
    .all<Attempt>();
  await Promise.allSettled(rows.results.map((row) => drop(env, row)));
}

/** `boatOrg`: the workspace whose Boat runs the sandbox (a team, for a member's own sign-in started there); the login is saved in `org`. */
export async function startDevinSignIn(env: RuntimeEnv, org: string, boatOrg = org) {
  const previous = await read(env, org);
  if (previous && Date.now() - previous.created_at < TTL) {
    if (previous.url && !previous.finishing) return previous.url;
    throw new DevinSignInError(409, "A Devin sign-in is already in progress.");
  }
  if (previous) await drop(env, previous);
  const boat = await buildBoat(env, boatOrg).catch(() => {
    throw new DevinSignInError(409, "Connect Boat in Machine before signing in to Devin.");
  });
  if (!boat.base) throw new DevinSignInError(409, "Connect a base snapshot in Machine before signing in to Devin.");
  const attempt = crypto.randomUUID();
  const created_at = Date.now();
  const claim = await env.DB.prepare("insert or ignore into devin_sign_ins (org_id, attempt, created_at, boat_org) values (?, ?, ?, ?)").bind(org, attempt, created_at, boatOrg).run();
  if (claim.meta.changes !== 1) throw new DevinSignInError(409, "A Devin sign-in is already starting.");
  let box_id: string | null = null;
  try {
    const { id } = await boat.driver.createBuildSandbox({ name: "dorks-devin-sign-in", label: org, labelKey: "devin-sign-in", key: attempt, from: boat.base });
    box_id = id;
    await env.DB.prepare("update devin_sign_ins set box_id = ? where org_id = ? and attempt = ?").bind(id, org, attempt).run();
    await boat.driver.waitReady(id);
    await boat.driver.run(id, `mkdir -m 700 ${ROOT}`, 15);
    await boat.driver.writeFile(id, ROOT + "/login.sh", SCRIPT, "utf8");
    await boat.driver.runDetached(id, `bash ${ROOT}/login.sh`);
    const result = await boat.driver.run(id, `for i in $(seq 1 200); do [ -s ${ROOT}/link ] && break; sleep .4; done; test -s ${ROOT}/link`, 90);
    if (result.exitCode !== 0) throw new Error("Missing Devin approval address");
    const url = consent((await boat.driver.readFile(id, ROOT + "/link")).trim()).url.href;
    await env.DB.prepare("update devin_sign_ins set url = ? where org_id = ? and attempt = ?").bind(url, org, attempt).run();
    return url;
  } catch {
    await drop(env, { org_id: org, attempt, box_id, url: null, finishing: 0, created_at, boat_org: boatOrg }).catch(() => {});
    throw new DevinSignInError(502, "Could not open the Devin browser sign-in. Try again.");
  }
}

export async function finishDevinSignIn(env: RuntimeEnv, org: string, user: string, value: unknown) {
  const row = await read(env, org);
  if (!row?.url || !row.box_id || Date.now() - row.created_at >= TTL) throw new DevinSignInError(409, "Start a new Devin sign-in.");
  const callback = devinCallback(row.url, value);
  const claimed = await env.DB.prepare("update devin_sign_ins set finishing = 1, created_at = ? where org_id = ? and attempt = ? and finishing = 0").bind(Date.now(), org, row.attempt).run();
  if (claimed.meta.changes !== 1) throw new DevinSignInError(409, "The Devin sign-in is already finishing.");
  try {
    const { driver } = await buildBoat(env, row.boat_org ?? org);
    await driver.writeFile(row.box_id, ROOT + "/callback", callback, "utf8");
    const result = await driver.run(
      row.box_id,
      `curl --noproxy '*' -fsS --max-time 30 -o /dev/null "$(cat ${ROOT}/callback)"; rm -f ${ROOT}/callback; for i in $(seq 1 100); do [ -s ${FILE} ] && break; sleep .3; done; test -s ${FILE}`,
      75,
    );
    if (result.exitCode !== 0) throw new Error("Missing Devin credentials");
    const credentials = (await driver.readFile(row.box_id, FILE)).trim();
    if (!credentials || new TextEncoder().encode(credentials).length > 16384) throw new Error("Invalid Devin credentials");
    await setSecret(env, org, DEVIN_CREDENTIALS, credentials, user);
  } catch {
    throw new DevinSignInError(502, "Devin did not finish signing in. Start a new sign-in.");
  } finally {
    await drop(env, row).catch(() => {});
  }
}
