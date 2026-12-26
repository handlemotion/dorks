// A Linux worker's hosted iOS simulator (docs/mac-workers.md, "Simulators on Linux"): the simulator_* MCP tools (mcp.ts) lease one from
// Run Cloud through the Worker (the bridge's `simulator` op). The team's Run Cloud key stays in the Worker and Run Cloud scopes no credential
// to one session, so the box asks the Worker for every screenshot, tap, install and remote Xcode build; the only thing it moves itself is an
// app build or source tarball, from this box to the signed storage URL the Worker reserved.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/** What the Worker's `simulator` op takes (dorks-cloud simulators.ts, simulatorOp). */
export const SIMULATOR_ACTIONS = ["status", "lease", "release", "upload", "finalize", "install", "screenshot", "use", "logs", "build_prepare", "build_start", "build_get", "build_list"];
/** Starting a simulator and installing a build take minutes at Run Cloud (the Worker allows an install 240 s), so the box waits longer than that. */
export const SIMULATOR_WAIT_MS = 270_000;

export type Lease = { instanceId: string; model: string; streamUrl: string | null; expiresAt: number };

export type XcodeBuildInfo = {
  id: string;
  status: string;
  zone?: string;
  options?: Record<string, unknown>;
  artifact?: {
    kind?: string;
    filename?: string;
    byteSize?: number | null;
    available?: boolean;
    installable?: boolean;
    assetId?: string | null;
  };
  reuse?: { mode?: "full" | "rebundle"; basisBuildId?: string | null; nativeFingerprint?: string | null };
  failure?: { reason?: string; category?: string; stage?: string | null; action?: string } | null;
};

export const isInstallableBuild = (b: XcodeBuildInfo | null | undefined) =>
  b?.artifact?.kind === "simulator-app" && !!b.artifact.assetId && (b.artifact.installable === true || (b.status === "succeeded" && b.artifact.available === true));

export const isTerminalBuild = (b: XcodeBuildInfo | null | undefined) => b?.status === "succeeded" || b?.status === "failed" || b?.status === "cancelled";

const run = (cmd: string, args: string[], opts: { cwd?: string; timeout?: number } = {}) =>
  new Promise<string>((resolvePromise, reject) =>
    execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeout ?? 300_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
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
        : resolvePromise(String(stdout)),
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

/** Matches Run Cloud's default source exclusions plus node_modules so uploads stay small and fast. */
const EXCLUDED_DIRS = new Set([".git", ".runcloud-home", "xcuserdata", "build", ".build", "DerivedData", "Index.noindex", "ModuleCache.noindex", ".index-build", ".swiftpm", "Pods", "node_modules"]);

function isExcludedSourcePath(relPath: string, extraIgnore: string[]): boolean {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (!normalized) return true;
  const parts = normalized.split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  if (name === ".DS_Store" || name.endsWith(".dSYM")) return true;
  if (parts.some((p) => EXCLUDED_DIRS.has(p))) return true;
  if (parts.some((p, i) => p === "Carthage" && parts[i + 1] === "Build")) return true;
  for (const raw of extraIgnore) {
    const ig = raw.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!ig) continue;
    if (normalized === ig || normalized.startsWith(`${ig}/`)) return true;
  }
  return false;
}

function walkFiles(root: string, extraIgnore: string[]): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).replaceAll("\\", "/");
      if (isExcludedSourcePath(rel, extraIgnore)) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() || entry.isSymbolicLink()) out.push(rel);
    }
  };
  visit(root);
  return out;
}

function insideRoot(realRoot: string, candidate: string): boolean {
  try {
    const target = realpathSync(candidate);
    return target === realRoot || target.startsWith(`${realRoot}${sep}`);
  } catch {
    return false;
  }
}

/** Packs a source tree for Run Cloud's remote Xcode build: respects .gitignore (when in git), skips build caches and node_modules, and hashes it. */
export async function packSource(sourcePath: string, extraIgnore: string[] = []): Promise<{ file: string; name: string; byteSize: number; sha256: string; temp: string }> {
  const root = resolve(sourcePath);
  let st;
  try {
    st = statSync(root);
  } catch {
    throw new Error(`Source directory does not exist: ${sourcePath}`);
  }
  if (!st.isDirectory()) throw new Error(`Source path must be a directory: ${sourcePath}`);
  const realRoot = realpathSync(root);

  let candidates: string[];
  try {
    const raw = await run("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
    candidates = raw.split("\0").filter(Boolean);
  } catch {
    candidates = walkFiles(root, extraIgnore);
  }

  const files: string[] = [];
  for (const rel of candidates) {
    if (isExcludedSourcePath(rel, extraIgnore)) continue;
    const full = join(root, rel);
    try {
      const lst = lstatSync(full);
      if (lst.isDirectory()) continue;
      if (lst.isSymbolicLink() && !insideRoot(realRoot, full)) continue;
      if (lst.isFile() || lst.isSymbolicLink()) files.push(rel);
    } catch {
      // Deleted tracked file or unreadable entry.
    }
  }
  if (!files.length) throw new Error(`No source files found in ${sourcePath}.`);

  const temp = mkdtempSync(join(tmpdir(), "dorks-src-"));
  try {
    const listFile = join(temp, "files.nul");
    const out = join(temp, "source.tar.gz");
    writeFileSync(listFile, files.join("\0") + "\0");
    await run("tar", ["-czf", out, "-C", root, "--null", "-T", listFile]);
    const sha256 = await sha256File(out);
    return { file: out, name: "source.tar.gz", byteSize: statSync(out).size, sha256, temp };
  } catch (e) {
    removeTemp(temp);
    throw e;
  }
}

function hasExpoOrRn(dir: string): boolean {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if ("expo" in deps || "react-native" in deps) return true;
  } catch {
    return false;
  }
  return existsSync(join(dir, "app.json")) || existsSync(join(dir, "app.config.ts")) || existsSync(join(dir, "app.config.js"));
}

const sanitizeAppId = (raw: string) =>
  raw
    .replace(/[^A-Za-z0-9_.:-]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 200) || "dorks-ios";

/** Detects an Expo/React Native app directory (including monorepos like apps/mobile) and builds a stable applicationId for Run Cloud build caching. */
export async function detectIosProject(rootPath: string, explicitExpoDir?: string): Promise<{ isReactNative: boolean; expoAppDir?: string; applicationId: string }> {
  const root = resolve(rootPath);
  let expoAppDir: string | undefined;
  let isReactNative = false;
  if (explicitExpoDir !== undefined) {
    const clean = explicitExpoDir.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
    isReactNative = true;
    expoAppDir = clean && clean !== "." ? clean : undefined;
  } else if (hasExpoOrRn(root)) {
    isReactNative = true;
  } else {
    const candidates = ["apps/mobile", "mobile", "app", "apps/ios"];
    try {
      for (const parent of ["apps", "packages"]) {
        const p = join(root, parent);
        if (!existsSync(p)) continue;
        for (const entry of readdirSync(p, { withFileTypes: true })) {
          if (entry.isDirectory()) candidates.push(`${parent}/${entry.name}`);
        }
      }
    } catch {
      // Ignore unreadable directories.
    }
    const seen = new Set<string>();
    for (const rel of candidates) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      if (hasExpoOrRn(join(root, rel))) {
        isReactNative = true;
        expoAppDir = rel;
        break;
      }
    }
  }
  let repoSlug = basename(root);
  try {
    const remote = (await run("git", ["-C", root, "remote", "get-url", "origin"])).trim();
    const m = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(remote);
    if (m?.[1]) repoSlug = m[1];
  } catch {
    // Not a git repo or no origin remote.
  }
  const applicationId = sanitizeAppId(expoAppDir ? `${repoSlug}:${expoAppDir}` : repoSlug);
  return { isReactNative, expoAppDir, applicationId };
}

const basisCacheFile = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "dorks", "runcloud-builds.json");

export function readBasisBuild(applicationId: string): string | null {
  try {
    const data = JSON.parse(readFileSync(basisCacheFile(), "utf8")) as Record<string, unknown>;
    const v = data[applicationId];
    return typeof v === "string" && /^xcb_[A-Za-z0-9]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function writeBasisBuild(applicationId: string, buildId: string) {
  if (!/^xcb_[A-Za-z0-9]+$/.test(buildId)) return;
  try {
    const file = basisCacheFile();
    mkdirSync(dirname(file), { recursive: true });
    let data: Record<string, string> = {};
    try {
      data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      // Fresh cache.
    }
    data[applicationId] = buildId;
    writeFileSync(file, JSON.stringify(data, null, 2));
  } catch {
    // Cache is best-effort.
  }
}

export function clearBasisBuild(applicationId: string) {
  try {
    const file = basisCacheFile();
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    delete data[applicationId];
    writeFileSync(file, JSON.stringify(data, null, 2));
  } catch {
    // Ignore missing cache.
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolvePromise, reject) =>
    createReadStream(file)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolvePromise())
      .on("error", reject),
  );
  return hash.digest("hex");
}

/** The size and MD5 Run Cloud checks an upload against. */
export async function fingerprint(file: string): Promise<{ byteSize: number; md5: string }> {
  const hash = createHash("md5");
  await new Promise<void>((resolvePromise, reject) =>
    createReadStream(file)
      .on("data", (c) => hash.update(c))
      .on("end", () => resolvePromise())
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

/** Uploads a source tarball to the signed URL Run Cloud reserved for an Xcode build (HTTP 412 means the same immutable source is already there). */
export async function uploadSource(upload: { url: string; headers: Record<string, string> }, file: string) {
  const body = await readFile(file);
  const res = await fetch(upload.url, {
    method: "PUT",
    headers: { "content-type": "application/gzip", ...upload.headers },
    body,
    signal: AbortSignal.timeout(600_000),
  });
  if (!res.ok && res.status !== 412) throw new Error(`The source upload to Run Cloud failed (HTTP ${res.status}).`);
}

export const removeTemp = (dir: string | null) => {
  if (dir) rmSync(dir, { recursive: true, force: true });
};
