import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { resolve } from "node:path";
import { CLOUD_BASE_ENVIRONMENT, CREDIT_KEY_ACTIONS } from "../src/cloud-credit/actions";
import { Boat } from "../src/cloud-credit/boat";
import { inEnvironment } from "../src/runtime/boatEnv";
import { boatBox } from "@dorks/core/boat";
import { boatSnapshotDriver } from "@dorks/core/boatSnapshots";

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length) throw new Error("Usage: pnpm run snapshot:prepare <output path | --check>");
const verifyOnly = output === "--check";
const outputPath = resolve(output);
if (!verifyOnly && existsSync(outputPath)) throw new Error("Choose a new file for the snapshot configuration.");
const root = fileURLToPath(new URL("../../..", import.meta.url));
const cwd = { cwd: root, encoding: "utf8" } as const;
const ref = execFileSync("git", ["rev-parse", "HEAD"], cwd).trim();
const bridgeSources = ["infra/bridge", "infra/snapshot", "packages/core", "packages/shared", "pnpm-lock.yaml"];
if (!verifyOnly && execFileSync("git", ["status", "--porcelain", "--untracked-files=normal", "--", ...bridgeSources], cwd)) {
  throw new Error("Commit the bridge and snapshot inputs before preparing a release.");
}
const { BOAT_API_KEY, BOAT_ORG = "" } = process.env;
if (!verifyOnly && !BOAT_API_KEY) throw new Error("BOAT_API_KEY must come from the Boat administrator's Doppler configuration.");
const buildEnv = { ...process.env };
for (const name of Object.keys(buildEnv)) {
  if (/^(?:BOAT_|DOPPLER_|CLOUDFLARE_|CF_|GH_TOKEN$|GITHUB_TOKEN$)/.test(name)) delete buildEnv[name];
}
execFileSync("pnpm", ["--filter", "@dorks/bridge", "build"], { cwd: root, env: buildEnv, stdio: "inherit" });
const bridgeFile = resolve(root, "infra/bridge/dist/cli.mjs");
const installerFile = resolve(root, "infra/snapshot/boat-install.sh");
const installerId = createHash("sha256").update(readFileSync(installerFile)).digest("hex").slice(0, 12);
const snapshot = `dorks-cloud-${ref.slice(0, 8)}-${installerId.slice(0, 8)}`;
const org = BOAT_ORG || undefined;
const t0 = Date.now();
const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${msg}`);

// The same paths, checksum check and installer call as "Prepare Boat".
const BRIDGE_PATH = "/home/user/dorks-bridge.mjs";
const INSTALLER_PATH = "/home/user/boat-install.sh";
const INSTALL_TIMEOUT_SECONDS = 600;

async function build() {
  const bridge = readFileSync(bridgeFile);
  const installer = readFileSync(installerFile, "utf8");
  const bridgeSha256 = createHash("sha256").update(bridge).digest("hex");
  const bundleId = installerId;
  // Built in the locked base environment: an org's key reaches a saved snapshot only through the environment of its source.
  await new Boat({ BOAT_API_KEY, BOAT_ORG } as never).ensureEnvironment(CLOUD_BASE_ENVIRONMENT);
  const driver = boatSnapshotDriver({ apiKey: BOAT_API_KEY!, org, fetch: inEnvironment(CLOUD_BASE_ENVIRONMENT) });
  const existing = await driver.getSnapshot(snapshot);
  if (existing?.status === "ready") return;
  if (existing && existing.status !== "failed") throw new Error("The release snapshot is already being built.");
  const label = createHash("sha256").update(`dorks-cloud-snapshot\n${snapshot}`).digest("hex");
  const { id } = await driver.createBuildSandbox({ name: "dorks-cloud-base-build", label, key: `dorks-cloud-build-${label.slice(0, 16)}-${randomBytes(4).toString("hex")}` });
  log(`build sandbox ${id} in environment ${CLOUD_BASE_ENVIRONMENT} (locked: no account credentials), 2 h lifetime`);
  try {
    await driver.waitReady(id);
    await driver.writeFile(id, BRIDGE_PATH, bridge.toString("base64"), "base64");
    await driver.writeFile(id, INSTALLER_PATH, installer, "utf8");
    const check = await driver.run(id, `echo "${bridgeSha256}  ${BRIDGE_PATH}" | sha256sum -c -`, 60);
    if (check.exitCode !== 0) throw new Error("the uploaded bridge did not match its checksum");
    log(`uploaded the bridge (sha256 ${bridgeSha256.slice(0, 12)}) and the installer (${bundleId})`);
    const install = await driver.run(id, `cd /home/user && DORKS_BUNDLE_ID=${bundleId} bash boat-install.sh`, INSTALL_TIMEOUT_SECONDS);
    if (install.timedOut || install.exitCode !== 0)
      throw new Error(`the installer failed (exit ${install.exitCode}): ${(install.stderr || install.stdout).trim().split("\n").slice(-4).join(" ").slice(-400)}`);
    log("installer done");
    await driver.saveSnapshot(id, snapshot);
    for (let i = 0; ; i++) {
      const s = await driver.getSnapshot(snapshot);
      if (s?.status === "ready" && (!s.sourceSandboxId || s.sourceSandboxId === id)) break;
      if (s?.status === "failed" && s.sourceSandboxId === id) throw new Error(`Boat could not save the snapshot: ${s.error ?? "unknown"}`);
      if (i > 400) throw new Error("the snapshot did not become ready in 20 minutes");
      await new Promise((r) => setTimeout(r, 3000));
    }
    log(`saved snapshot ${snapshot}: ready`);
  } finally {
    await driver.deleteSandbox(id);
    log(`build sandbox ${id} deleted`);
  }
}

/** Boots a sandbox from the snapshot as an org's create job would, up to its bridge started; then deletes it. */
async function boot(snapshot: string, opts: { apiKey: string; environment?: string; who: string }) {
  const box = boatBox({ apiKey: opts.apiKey, scope: `dorks-cloud:snapshot-check`, org, ...(opts.environment ? { fetch: inEnvironment(opts.environment) } : {}) });
  const name = `snapshot-check-${randomBytes(4).toString("hex")}`;
  const started = Date.now();
  let allocatedId: string | undefined;
  try {
    const { id } = await box.createFromSnapshot(snapshot, {
      name,
      initCommand: "dorks-bridge",
      env: { DORK_ID: name, BRIDGE_PORT: "4748", BRIDGE_SECRET: randomBytes(32).toString("hex") },
      generation: 0,
      onAllocated: async (id) => {
        allocatedId = id;
        return true;
      },
    });
    log(`${opts.who}: sandbox ${id} ready with its bridge started (flock and dorks-bridge present) in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  } finally {
    if (allocatedId) {
      await box.delete(allocatedId);
      log(`${opts.who}: sandbox ${allocatedId} deleted`);
    }
  }
}

/** The check that matters for Dorks Cloud: a cloud credit key (scoped to one locked environment) boots from the snapshot. */
async function verifyScoped(snapshot: string) {
  // The same calls as an org's account (src/cloud-credit/accounts.ts) and scripts/boat-probe.mjs: ensureEnvironment (create, then
  // lock), then POST /api-keys/scoped with the cloud credit actions and environmentIds [that env, the base env]. The key is a
  // throwaway, so it expires in 1 h like the probe's instead of in 24 h like an org's.
  const admin = new Boat({ BOAT_API_KEY, BOAT_ORG } as never);
  const envName = `dorks-snapcheck-${randomBytes(4).toString("hex")}`;
  const environment = await admin.ensureEnvironment(envName);
  log(`throwaway environment ${envName}, locked like an org's (every pass-through off)`);
  let key: { id: string; secret: string } | null = null;
  try {
    const base = await admin.ensureEnvironment(CLOUD_BASE_ENVIRONMENT);
    key = await admin.createScopedKey(envName, [environment.id, base.id], CREDIT_KEY_ACTIONS, "1h");
    log(`key scoped to it with the cloud credit actions (${CREDIT_KEY_ACTIONS.length}), ttl 1h`);
    await boot(snapshot, { apiKey: key.secret, environment: envName, who: "scoped key" });
  } finally {
    if (key) await admin.revokeKey(key.id).then(() => log("scoped key revoked"));
    await admin.deleteEnvironment(environment.id).then(() => log(`environment ${envName} deleted`));
  }
}

/** Verify that the share can boot a session and create a build image before saving it. */
async function share(snapshot: string) {
  const headers = { authorization: `Bearer ${BOAT_API_KEY}`, "content-type": "application/json", ...(org ? { "x-boat-org": org } : {}) };
  const base = `https://boat.dev/api/v1/saved-snapshots/${encodeURIComponent(snapshot)}/shares`;
  const res = await fetch(base, { method: "POST", headers, body: "{}" });
  const body = (await res.json().catch(() => ({}))) as { shareCode?: string; share?: { id?: string; codePrefix?: string } };
  if (!res.ok || !body.shareCode?.startsWith("bsh_") || !body.share?.id) throw new Error(`Boat did not make a share code for ${snapshot} (${res.status})`);
  const code = body.shareCode;
  try {
    // A session's box: core's driver, from the code, the bridge as its init command (jobs.ts create). No environment: the key's default.
    await boot(code, { apiKey: BOAT_API_KEY!, who: "share code" });
    // A build image on top (buildRuns.ts): a build sandbox from the code, saved as a snapshot of this account, then deleted.
    const driver = boatSnapshotDriver({ apiKey: BOAT_API_KEY!, org });
    const label = createHash("sha256").update(`dorks-share-check\n${snapshot}`).digest("hex");
    const { id } = await driver.createBuildSandbox({ name: "dorks-share-check", label, labelKey: "dorks-run", key: `dorks-share-check-${randomBytes(4).toString("hex")}`, from: code });
    const image = `dorks-sharecheck-${randomBytes(4).toString("hex")}`;
    try {
      await driver.waitReady(id);
      const which = await driver.run(id, "command -v dorks-bridge flock gh codex", 60);
      if (which.exitCode !== 0) throw new Error(`a sandbox from the code lacks the bridge's tools: ${which.stdout.trim()}`);
      log(`share code: build sandbox ${id} ready, dorks-bridge, flock, gh and codex on its PATH`);
      await driver.saveSnapshot(id, image);
      for (let i = 0; ; i++) {
        const s = await driver.getSnapshot(image);
        if (s?.status === "ready") break;
        if (s?.status === "failed") throw new Error(`Boat could not save a build image from the code: ${s.error ?? "unknown"}`);
        if (i > 400) throw new Error("the build image did not become ready in 20 minutes");
        await new Promise((r) => setTimeout(r, 3000));
      }
      log(`share code: a build image (${image}) saved from it: ready`);
    } finally {
      await driver.deleteSnapshot(image).then(() => log(`build image ${image} deleted`));
      await driver.deleteSandbox(id).then(() => log(`build sandbox ${id} deleted`));
    }
  } catch (e) {
    await fetch(`${base}/${body.share.id}`, { method: "DELETE", headers }).catch(() => {});
    log("Revoked the new share code after a failed verification");
    throw e;
  }
  writeFileSync(outputPath, JSON.stringify({ CLOUD_BOAT_SNAPSHOT: snapshot, BOAT_BASE_SHARE: code }), { mode: 0o600, flag: "wx" });
}

if (!verifyOnly) {
  await build();
  await verifyScoped(snapshot);
  await share(snapshot);
}
console.log(`CLOUD_BOAT_SNAPSHOT=${snapshot}`);
