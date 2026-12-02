// The dev loop for the Mac app's UI: the companion server (apps/server, Bun) and the web app with HMR. Sessions run on the
// dorks-cloud Worker (its own repository); run it locally there (`pnpm dev`, http://localhost:8787), which the companion uses by
// default here. Set DORKS_CLOUD_URL to use another one.
//   pnpm dev                 companion + web (http://localhost:3000)
// Data lives in .dev-data (git-ignored); delete it for a fresh start. The owner token is a fixed, dev-only value (override with
// DORKS_OWNER_TOKEN, DORKS_DATA_DIR, DORKS_UI_PORT).
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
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
const token = process.env.DORKS_OWNER_TOKEN || "dev-owner-token";
const env = {
  ...process.env,
  DORKS_DATA_DIR: process.env.DORKS_DATA_DIR || join(root, ".dev-data"),
  DORKS_OWNER_TOKEN: token,
  DORKS_CLOUD_URL: process.env.DORKS_CLOUD_URL ?? "http://localhost:8787",
  DORKS_UI_ORIGINS: [process.env.DORKS_UI_ORIGINS || "http://localhost:3000,http://127.0.0.1:3000", `http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`].join(","),
};

const children = [];
let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
};
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
const run = (name, cmd, args, opts) => {
  const child = spawn(cmd, args, opts);
  children.push(child);
  child.on("exit", (code) => {
    if (!stopping) console.error(`[dev] ${name} exited (${code}); stopping`);
    stop(code ?? 1);
  });
  return child;
};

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
