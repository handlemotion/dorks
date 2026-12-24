#!/usr/bin/env node
// UI screenshots in one command, for workers and people: `pnpm shots <scenario…|all|list> [--dark|--light] [--width 390|1440]`.
// It serves a static build of the web app (a few seconds, and reused while apps/web and packages are unchanged). Every scenario at every
// width is a job with its own in-memory mock server and the same seed (scenarios.mjs), and jobs run side by side in one headless Chrome:
// open the deep link, wait for what the scenario names to be on screen, run its steps, save PNGs. Everything stops at the end.
// Light and dark at 1440 and 390 by default. Prints each PNG's path, then wall time and peak memory (PSS of every process it started).
//   --dark / --light       one appearance only
//   --width 390,1440       widths (comma separated); heights are 900 (desktop) and 844 (phone)
//   --scale 1              device pixel ratio (2 by default, what screenshot_share wants)
//   --out DIR              where PNGs go (/tmp/shots by default)
//   --dev                  the Vite dev server instead of the build (slower to open pages, and heavier)
//   --rebuild              build again even when the cached build is current
//   --jobs 4               how many jobs run at once (one per CPU, at most 4)
//   --url '/route?x=1'     shoot a hash route that no scenario names, after the same seed ('?phone=Dove' for the phone preview)
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect, createServer as netServer } from "node:net";
import { availableParallelism } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "./chrome.mjs";
import { scenarios, seed } from "./scenarios.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const WEB = join(ROOT, "apps/web");
const DIST = join(WEB, "dist/shots");
const TOKEN = "mock-owner-token";
const VP = join(ROOT, "node_modules/.bin/vp");
// A development-mode build: the app takes the mock connection only when import.meta.env.DEV (src/lib/connection.ts), and the dev-only
// routes (#/dev/chat?look=…) stay in. Still plain static files: no dev server, watcher or on-demand transforms, and unminified since
// nothing ships these files.
const BUILD = ["build", "--mode", "development", "--minify", "false", "--outDir", "dist/shots", "--emptyOutDir", "--logLevel", "warn"];
const started = Date.now();
const trace = (what) => process.env.SHOTS_TRACE && console.error(`  ${((Date.now() - started) / 1000).toFixed(1)} s  ${what}`);

// ---- arguments
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const valued = new Set(["--width", "--scale", "--out", "--url", "--jobs"]);
const names = argv.filter((a, i) => !a.startsWith("--") && !valued.has(argv[i - 1]));
const usage = () =>
  [
    "Usage: pnpm shots <scenario…|all> [--dark|--light] [--width 390,1440] [--scale 2] [--out DIR] [--dev] [--jobs 4] [--url /route]",
    "",
    "Scenarios:",
    ...scenarios.map((s) => `  ${s.name.padEnd(22)}${s.about}`),
  ].join("\n");
if (flag("--help") || names[0] === "list" || (!names.length && !option("--url"))) {
  console.log(usage());
  process.exit(names[0] === "list" || flag("--help") ? 0 : 1);
}
const custom = option("--url");
const picked = names.includes("all") ? scenarios : names.map((n) => scenarios.find((s) => s.name === n) ?? fail(`Unknown scenario "${n}".\n\n${usage()}`));
if (custom) picked.push({ name: custom.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "url", path: () => custom, ready: "body" });
const themes = flag("--dark") ? ["dark"] : flag("--light") ? ["light"] : ["light", "dark"];
const widths = option("--width", "1440,390").split(",").map(Number);
const scale = Number(option("--scale", "1"));
const out = resolve(option("--out", "/tmp/shots"));
const dev = flag("--dev");
const jobsAtOnce = Math.max(1, Number(option("--jobs", String(Math.min(4, availableParallelism())))) || 1);

function fail(message) {
  console.error(message);
  process.exit(1);
}

// ---- peak memory: the PSS of this process and everything under it, sampled every 200 ms (PSS splits Chrome's shared pages fairly)
let peak = 0;
const pss = (pid) => {
  try {
    return Number(/Pss:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
};
const sample = () => {
  if (!existsSync("/proc/self/smaps_rollup")) return;
  const children = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const ppid = Number(readFileSync(`/proc/${d}/stat`, "utf8").split(") ")[1].split(" ")[1]);
      children.set(ppid, [...(children.get(ppid) ?? []), Number(d)]);
    } catch {}
  }
  let total = 0;
  const walk = (pid) => {
    total += pss(pid);
    for (const c of children.get(pid) ?? []) walk(c);
  };
  walk(process.pid);
  peak = Math.max(peak, total);
};
const sampler = setInterval(sample, 200);

// ---- processes we start, all stopped on exit
const procs = [];
// Each child leads its own process group, so pnpm's own children (Vite, the build) stop with it.
const stopAll = () =>
  procs.forEach((p) => {
    if (p.exitCode !== null) return;
    try {
      process.kill(-p.pid, "SIGTERM");
    } catch {
      p.kill("SIGTERM");
    }
  });
process.on("exit", stopAll);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const freePort = () =>
  new Promise((done) => {
    const s = netServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** Starts a command and resolves once a line of its output matches `ready` (or it exits, which is an error). */
const start = (cmd, args, { env, cwd, ready, what }) =>
  new Promise((done, reject) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    procs.push(p);
    let log = "";
    const read = (chunk) => {
      log = (log + chunk).slice(-4000);
      if (ready.test(log)) done(p);
    };
    p.stdout.on("data", read);
    p.stderr.on("data", read);
    p.on("exit", (code) => reject(new Error(`${what} exited (${code}) before it was ready:\n${log}`)));
  });

// ---- the build: reused while the sources it is made from are unchanged (their committed tree plus any uncommitted edits)
function fingerprint() {
  const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" });
  const paths = ["apps/web", "packages", "pnpm-lock.yaml"];
  const tree = git("rev-parse", ...paths.map((p) => `HEAD:${p}`));
  const dirty = git("status", "--porcelain", "--untracked-files=all", "--", ...paths)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const file = join(ROOT, line.slice(3).split(" -> ").pop());
      return existsSync(file) ? `${line} ${statSync(file).mtimeMs} ${statSync(file).size}` : line;
    });
  return createHash("sha256")
    .update(BUILD.join(" ") + " NODE_ENV=development")
    .update(tree)
    .update(dirty.join("\n"))
    .digest("hex");
}

async function ensureBuild() {
  const stamp = join(DIST, ".fingerprint");
  const want = fingerprint();
  if (!flag("--rebuild") && existsSync(stamp) && readFileSync(stamp, "utf8") === want) return "cached";
  console.error("Building the web app (once; reused until apps/web or packages change)…");
  // NODE_ENV=development is what makes import.meta.env.DEV true in a build (--mode alone does not).
  const env = { ...process.env, NODE_ENV: "development" };
  delete env.MOCK_PORT;
  const cmd = existsSync(VP) ? VP : "pnpm";
  const args = existsSync(VP) ? BUILD : ["exec", "vp", ...BUILD];
  await new Promise((done, reject) => {
    const p = spawn(cmd, args, { cwd: WEB, env, stdio: ["ignore", "inherit", "inherit"], detached: true });
    procs.push(p);
    p.on("exit", (code) => (code === 0 ? done() : reject(new Error(`vp build failed (${code})`))));
  });
  writeFileSync(stamp, want);
  return "built";
}

// ---- the static server: the build, with the mock connection the dev server would inject, and /api, /images and /cloud proxied
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};
/** Passes a request on to a local port. */
const forward = (req, res, port) => {
  const up = request({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
  res.on("close", () => up.destroy());
  req.pipe(up);
};
const toMock = (url) => /^\/(api|images|cloud)(\/|$|\?)/.test(url);

/** The Vite dev server with this job's mock server behind /api, /images and /cloud. */
function serveVite(vitePort, mockPort) {
  const server = createServer((req, res) => forward(req, res, toMock(req.url) ? mockPort : vitePort));
  server.on("upgrade", (req, socket, head) => {
    const up = connect(toMock(req.url) ? mockPort : vitePort, "127.0.0.1", () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  return listen(server);
}
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));

function serveBuild(mockPort) {
  const boot = `<script>window.__DORKS__={apiUrl:location.origin,ownerToken:${JSON.stringify(TOKEN)}};</script>`;
  const phone = `<script>${readFileSync(join(WEB, "scripts/phone-preview.js"), "utf8")}</script>`;
  const index = readFileSync(join(DIST, "index.html"), "utf8").replace("</head>", () => `${boot}${phone}</head>`);
  // The phone preview's load gate (vite.config.ts, dorks-mock-runtime): answered at once here, since the build is already served.
  const pixel = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (toMock(url.pathname)) return forward(req, res, mockPort);
    if (url.pathname.startsWith("/__preview/")) return res.writeHead(200, { "content-type": "image/gif" }).end(pixel);
    const file = join(DIST, decodeURIComponent(url.pathname));
    if (url.pathname === "/" || !file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(200, { "content-type": "text/html" }).end(index);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "max-age=3600" });
    createReadStream(file).pipe(res);
  });
  return listen(server);
}

// ---- run
/** A mock server with the seed in it: its port, a caller for its API and the seeded ids. One per job, so no scenario sees another's work. */
async function startMock() {
  const port = await freePort();
  const env = { MOCK_PORT: String(port), MOCK_TOKEN: TOKEN, MOCK_CONFIGURED: "1", MOCK_BUILDS: "1", MOCK_TICK: "60" };
  const proc = await start("node", [join(ROOT, "packages/client/src/mock-cli.ts")], { env, ready: /"ready":true/, what: "The mock server" });
  // A Buffer body goes as it is, as `type` (an image for POST /api/images); anything else as JSON.
  const api = async (method, path, body, type = "application/json") => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": raw ? type : "application/json" },
      body: raw ? body : body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  return { port, proc, api, ids: await seed(api) };
}

/** One scenario at one width: the files it saved and what went wrong. */
async function shoot({ scenario, width }, app, seeded) {
  const files = [];
  const problems = [];
  const label = `${scenario.name} ${width}`;
  const phone = width < 768;
  const mock = await seeded;
  trace(`${label}: seeded`);
  const server = await (app.vite ? serveVite(app.vite, mock.port) : serveBuild(mock.port));
  const page = await app.chrome.page({ width, height: phone ? 844 : 900, scale, mobile: phone, dark: themes[0] === "dark" });
  try {
    // A path is a hash route (/dorks?dork=…); one that starts with ? is the page's own query (?phone=Dove, scripts/phone-preview.js).
    const path = scenario.path(mock.ids);
    await page.goto(`http://127.0.0.1:${server.address().port}/${path.startsWith("?") ? path : "#" + path}`);
    await page.waitFor(scenario.ready, dev ? 30000 : 10000); // --dev transforms a page's modules the first time it is opened
    await page.settle();
    trace(`${label}: ready`);
    const shot = async (step, opts) => {
      for (const theme of themes) {
        if (opts?.motion)
          await page.cdp("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-color-scheme", value: theme === "dark" ? "dark" : "light" },
              { name: "prefers-reduced-motion", value: "no-preference" },
            ],
          });
        else await page.theme(theme === "dark");
        await page.settle(1500);
        const file = join(out, [scenario.name, step, theme, width].filter(Boolean).join("-") + ".png");
        writeFileSync(file, await page.png());
        files.push(file);
        trace(file);
      }
    };
    if (scenario.run) await scenario.run(page, shot, mock.ids, width, mock.api);
    else await shot();
  } catch (e) {
    const file = join(out, `${scenario.name}-${width}-FAILED.png`);
    writeFileSync(file, await page.png().catch(() => Buffer.alloc(0)));
    problems.push(`${scenario.name} at ${width}: ${e.message.split("\n")[0]} (what the page showed: ${file})`);
  }
  if (page.errors.length) problems.push(`${scenario.name} at ${width}: page errors: ${page.errors.slice(0, 3).join(" | ")}`);
  await page.close();
  server.closeAllConnections();
  server.close();
  mock.proc.kill("SIGTERM");
  return { files, problems };
}

/** The Vite dev server (--dev). It proxies nothing: each job puts its own mock server in front of it. */
async function startVite() {
  const port = await freePort();
  const args = ["dev", "--port", String(port), "--host", "127.0.0.1", "--strictPort"];
  await start(existsSync(VP) ? VP : "pnpm", existsSync(VP) ? args : ["exec", "vp", ...args], {
    cwd: WEB,
    env: { MOCK_PORT: "9", MOCK_TOKEN: TOKEN },
    ready: /Local:|ready in/,
    what: "The Vite dev server",
  });
  return { port, how: "Vite dev server" };
}

const jobs = picked.flatMap((scenario) => widths.filter((w) => !scenario.widths || scenario.widths.includes(w)).map((width) => ({ scenario, width })));
let chrome;
try {
  // The first jobs' data is seeded while the app builds.
  const seeded = jobs.slice(0, jobsAtOnce).map(() => startMock());
  const [app, launched] = await Promise.all([dev ? startVite() : ensureBuild().then((how) => ({ how: `static build, ${how}` })), launchChrome().then((c) => (chrome = c)), ...seeded]);
  trace(`${app.how}, Chrome up`);
  mkdirSync(out, { recursive: true });
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await shoot(jobs[i], { chrome: launched, vite: app.port }, seeded[i] ?? startMock());
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobsAtOnce, jobs.length) }, worker));
  sample();
  const files = results.flatMap((r) => r.files);
  const problems = results.flatMap((r) => r.problems);
  console.log(files.join("\n"));
  for (const p of problems) console.error(`! ${p}`);
  console.error(
    `\n${files.length} shots in ${out} · ${((Date.now() - started) / 1000).toFixed(1)} s · peak ${(peak / 2 ** 30).toFixed(2)} GB (${app.how})` + "\nShare them with screenshot_share (path: <file>).",
  );
  process.exitCode = problems.length ? 1 : 0;
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  clearInterval(sampler);
  await chrome?.close();
  stopAll();
}
