// A Linux worker's hosted iOS simulator (docs/mac-workers.md, "Simulators on Linux"): the simulator_* MCP tools (mcp.ts) lease one from
// Run Cloud through the Worker (the bridge's `simulator` op). The team's Run Cloud key stays in the Worker and Run Cloud scopes no credential
// to one session, so the box asks the Worker for every screenshot, tap and install; the only thing it moves itself is the app build, from
// this box to the signed storage URL the Worker reserved.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/** What the Worker's `simulator` op takes (dorks-cloud simulators.ts, simulatorOp). */
export const SIMULATOR_ACTIONS = ["status", "lease", "release", "upload", "finalize", "install", "screenshot", "use", "logs"];
/** Starting a simulator and installing a build take minutes at Run Cloud (the Worker allows an install 240 s), so the box waits longer than that. */
export const SIMULATOR_WAIT_MS = 270_000;

export type Lease = { instanceId: string; model: string; streamUrl: string | null; expiresAt: number };

const run = (cmd: string, args: string[], opts: { cwd?: string; timeout?: number } = {}) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeout ?? 300_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      err
        ? reject(
            new Error(
              `${cmd} failed: ${String(stderr || err.message)
                .trim()
                .split("\n")
                .slice(-3)
                .join(" ")
                .slice(0, 400)}`,
            ),
          )
        : resolve(String(stdout)),
    ),
  );

/** An app to upload: a .zip, .tar.gz or .ipa as it is, an .app folder tarred first (into a temporary folder the caller removes). */
export async function packApp(path: string): Promise<{ file: string; name: string; temp: string | null }> {
  const st = statSync(path);
  if (st.isFile()) {
    if (!/\.(zip|tar\.gz|tgz|ipa)$/i.test(path)) throw new Error("Pass an .app folder, or a .zip, .tar.gz or .ipa of a simulator build.");
    return { file: path, name: basename(path), temp: null };
  }
  if (!st.isDirectory() || !/\.app\/?$/.test(path)) throw new Error("Pass an .app folder (a simulator build), or a .zip or .tar.gz of one.");
  const temp = mkdtempSync(join(tmpdir(), "dorks-sim-"));
  const app = basename(path.replace(/\/$/, ""));
  const out = join(temp, `${app}.tar.gz`);
  await run("tar", ["-czf", out, "-C", dirname(path.replace(/\/$/, "")), app]);
  return { file: out, name: `${app}.tar.gz`, temp };
}

/** The size and MD5 Run Cloud checks an upload against. */
export async function fingerprint(file: string): Promise<{ byteSize: number; md5: string }> {
  const hash = createHash("md5");
  await new Promise<void>((resolve, reject) =>
    createReadStream(file)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolve())
      .on("error", reject),
  );
  return { byteSize: statSync(file).size, md5: hash.digest("hex") };
}

/** Uploads a build to the signed URL the Worker reserved at Run Cloud (with the headers it named). */
export async function uploadApp(upload: { url: string; headers: Record<string, string> }, file: string) {
  const body = await readFile(file);
  const res = await fetch(upload.url, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream", ...upload.headers },
    body,
    signal: AbortSignal.timeout(600_000),
  });
  if (!res.ok) throw new Error(`The upload to Run Cloud failed (HTTP ${res.status}).`);
}

export const removeTemp = (dir: string | null) => {
  if (dir) rmSync(dir, { recursive: true, force: true });
};
