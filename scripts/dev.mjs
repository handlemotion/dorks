// Start the local Worker, sign-in site, companion and web app. DORKS_CLOUD_URL selects an external Worker.
// Data lives in .dev-data (git-ignored); delete it for a fresh start. The owner token is a fixed, dev-only value (override with
// DORKS_OWNER_TOKEN, DORKS_DATA_DIR, DORKS_UI_PORT).
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

if (spawnSync("bun", ["--version"], { stdio: "ignore" }).status !== 0) {
  console.error("Bun is required to run the companion from source (https://bun.sh). The desktop app ships it compiled.");
  process.exit(1);
}

// Pick the web port before starting the companion so its CORS allowlist and the printed link agree with Vite.
const availablePort = (port) =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(port, "localhost", () => {
      const chosen = probe.address().port;
      probe.close(() => resolve(chosen));
    });
  });
const webPort = await availablePort(3000).catch(() => availablePort(0));
const localCloud = process.env.DORKS_CLOUD_URL === undefined;
const cloudUrl = process.env.DORKS_CLOUD_URL ?? "http://localhost:8787";
const siteUrl = process.env.DORKS_SITE_URL ?? (localCloud ? "http://localhost:4321" : undefined);
const token = process.env.DORKS_OWNER_TOKEN || "dev-owner-token";
const env = {
  ...process.env,
  DORKS_DATA_DIR: process.env.DORKS_DATA_DIR || join(root, ".dev-data"),
  DORKS_OWNER_TOKEN: token,
  DORKS_CLOUD_URL: cloudUrl,
  ...(siteUrl ? { DORKS_SITE_URL: siteUrl } : {}),
  DORKS_UI_ORIGINS: [process.env.DORKS_UI_ORIGINS || "http://localhost:3000,http://127.0.0.1:3000", `http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`].join(","),
};

const children = [];
let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  setTimeout(() => process.exit(code), 300);
};
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
const run = (name, cmd, args, opts) => {
  const child = spawn(cmd, args, { ...opts, detached: process.platform !== "win32" });
  children.push(child);
  child.on("error", (error) => {
    console.error(`[dev] could not start ${name}: ${error.message}`);
    stop(1);
  });
  child.on("exit", (code) => {
    if (!stopping) console.error(`[dev] ${name} exited (${code}); stopping`);
    stop(code ?? 1);
  });
  return child;
};

if (localCloud) {
  try {
    await availablePort(8787);
    if (!process.env.DORKS_SITE_URL) await availablePort(4321);
  } catch (error) {
    console.error(`[dev] ${error.message}. Stop the local service or set DORKS_CLOUD_URL to use a running Worker.`);
    process.exit(1);
  }
  const cwd = join(root, "apps/cloud");
  const example = readFileSync(join(cwd, ".dev.vars.example"), "utf8");
  const vars = example
    .replace(/^(BETTER_AUTH_SECRET|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY)=$/gm, (_, name) => `${name}=${randomBytes(32).toString("base64")}`)
    .replace(/^BOAT_(API_URL|API_KEY)=.*$/gm, "");
  try {
    writeFileSync(join(cwd, ".dev.vars"), vars, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const migration = spawnSync("pnpm", ["db:migrate:local"], { cwd, env, stdio: "inherit" });
  if (migration.status !== 0) process.exit(migration.status ?? 1);
  run("cloud", "pnpm", ["dev"], { cwd, env, stdio: "inherit" });
  if (!process.env.DORKS_SITE_URL) {
    run("sign-in site", "pnpm", ["--filter", "@dorks/site", "dev", "--port", "4321", "--ignore-lock"], { cwd: root, env: { ...env, PUBLIC_CLOUD_URL: cloudUrl }, stdio: "inherit" });
  }
}

const server = run("companion", "bun", ["run", join(root, "apps/server/src/main.ts")], { env, stdio: ["ignore", "pipe", "inherit"] });
const ready = await new Promise((resolve) => {
  let buf = "";
  server.stdout.on("data", (d) => {
    buf += d;
    const line = buf.split("\n").find((l) => l.startsWith("{"));
    if (line) resolve(JSON.parse(line));
    else process.stdout.write(d);
  });
});
console.log(`[dev] companion: ${ready.ui} (Dorks Cloud: ${env.DORKS_CLOUD_URL || "off"})`);

run("web", "pnpm", ["--filter", "@dorks/web", "dev", "--port", String(webPort), "--strictPort"], { env, stdio: "inherit" });
if (!process.env.DORKS_OWNER_TOKEN) {
  console.log(`\n[dev] open http://localhost:${webPort}/?server=${encodeURIComponent(ready.ui)}&token=dev-owner-token\n`);
} else {
  console.log(`[dev] use http://localhost:${webPort}/?server=${encodeURIComponent(ready.ui)}&token=<your URL-encoded DORKS_OWNER_TOKEN>`);
}
