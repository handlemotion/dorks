import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const configPath = "wrangler.production.generated.json";
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !["--dry-run", "--verify"].includes(args[0]))) throw new Error("Usage: pnpm run deploy [--dry-run | --verify]");
const verify = args[0] === "--verify";
const dryRun = verify || args[0] === "--dry-run";
const localEnv = Object.fromEntries(["PATH", "HOME", "USER", "TMPDIR", "LANG", "CI"].map((name) => [name, process.env[name]]));
const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

function wrangler(args, capture = false) {
  return execFileSync("pnpm", ["exec", "wrangler", ...args], {
    cwd,
    ...(verify ? { env: localEnv, timeout: 120_000 } : {}),
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
}

const [database] = config.d1_databases;
if (!dryRun) {
  const databases = JSON.parse(wrangler(["d1", "list", "--json"], true));
  const matches = databases.filter((entry) => entry.name === database.database_name);
  if (matches.length !== 1 || !matches[0].uuid) throw new Error(`Could not find the existing D1 database ${database.database_name}.`);
  database.database_id = matches[0].uuid;
}

// Keep live environment variables and secrets, including the verified Boat snapshot and share code.
delete config.vars;
delete config.preview_urls;
config.keep_vars = true;
config.routes = [{ pattern: "api.dorks.build", custom_domain: true }];
config.workers_dev = true;
config.observability = { enabled: true };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function applyRemoteMigrations(useConfig) {
  for (let attempt = 1; ; attempt++) {
    try {
      wrangler(["d1", "migrations", "apply", "DB", "--remote", ...useConfig]);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
      const waitMs = attempt * 6_000;
      console.warn(`D1 migration attempt ${attempt} failed; retrying in ${waitMs / 1000}s...`);
      await sleep(waitMs);
    }
  }
}

/**
 * Failures that pass by themselves and leave the live Worker as it was, so the deploy is tried again; any other one stops it.
 * - Cloudflare refuses an upload whose startup takes over a second of CPU (code 10021), and its measure is noisy: near-identical
 *   bundles have taken from 340 to 930 ms.
 * - The container image is pushed before the Worker is uploaded, and Cloudflare's registry sometimes does not answer in time.
 */
const RETRIED = [
  ["code: 10021", "The Worker's startup went over the CPU limit"],
  ["Docker command exited with code", "The container image was not built or pushed"],
  ["timeout awaiting response headers", "Cloudflare's container registry timed out"],
];
async function deployWorker(args) {
  for (let attempt = 1; ; attempt++) {
    const { status, stdout, stderr, error } = spawnSync("pnpm", ["exec", "wrangler", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    if (status === 0) return;
    const output = `${stdout ?? ""}\n${stderr ?? ""}`;
    const why = RETRIED.find(([sign]) => output.includes(sign))?.[1];
    if (attempt >= 3 || !why) throw error ?? new Error(`wrangler deploy failed (${status})`);
    console.warn(`${why} on attempt ${attempt}; retrying in ${attempt * 10}s...`);
    await sleep(attempt * 10_000);
  }
}

const file = new URL(`../${configPath}`, import.meta.url);
writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600, flag: "wx" });
try {
  const useConfig = ["--config", configPath];
  if (!dryRun) await applyRemoteMigrations(useConfig);
  if (verify) await serveReleaseBundle(useConfig);
  else if (dryRun) wrangler(["deploy", ...useConfig, "--dry-run", "--containers-rollout=none"]);
  else await deployWorker(["deploy", ...useConfig]);
} finally {
  rmSync(file);
}

async function serveReleaseBundle(releaseConfig) {
  const port = Number(process.env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
  const scratch = mkdtempSync(join(tmpdir(), "dorks-worker-verification-"));
  const outdir = join(scratch, "bundle");
  try {
    wrangler(["deploy", ...releaseConfig, "--dry-run", "--containers-rollout=none", "--outdir", outdir]);
    const files = readdirSync(outdir).sort();
    const entries = files.filter((name) => /\.m?js$/.test(name));
    if (entries.length !== 1) throw new Error("The release must produce one Worker entry point");
    const artifact = createHash("sha256");
    for (const name of files.filter((name) => !name.endsWith(".map") && name !== "README.md")) {
      artifact
        .update(name)
        .update("\0")
        .update(readFileSync(join(outdir, name)))
        .update("\0");
    }
    const localConfig = join(scratch, "wrangler.json");
    const { build: _build, routes: _routes, triggers: _triggers, $schema: _schema, ...bindings } = config;
    writeFileSync(
      localConfig,
      JSON.stringify({
        ...bindings,
        main: join(outdir, entries[0]),
        base_dir: outdir,
        find_additional_modules: true,
        no_bundle: true,
        d1_databases: config.d1_databases.map((db) => ({ ...db, migrations_dir: resolve(cwd, db.migrations_dir) })),
        ...(config.containers
          ? {
              containers: config.containers.map((container) => (container.image.startsWith(".") ? { ...container, image: resolve(cwd, container.image) } : container)),
            }
          : {}),
      }),
    );
    const store = ["--config", localConfig, "--local", "--persist-to", join(scratch, "state")];
    wrangler(["d1", "migrations", "apply", "DB", ...store]);
    console.log(`Worker release bundle sha256:${artifact.digest("hex")} · local bindings · fresh D1`);
    await runLocalWorker(["dev", ...store, "--no-bundle", "--port", String(port), "--env-file", resolve(cwd, ".dev.vars.example")]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function runLocalWorker(args) {
  const child = spawn("pnpm", ["exec", "wrangler", ...args], { cwd, env: localEnv, stdio: "inherit" });
  const stop = () => child.kill("SIGTERM");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0 || signal === "SIGTERM") resolve();
        else reject(new Error(`The verification Worker exited (${code ?? signal})`));
      });
    });
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
