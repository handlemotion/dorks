// Proves @dorks/core runs on Cloudflare Workers: bundles every module in src/ with its dependencies (@dorks/shared, effect, zod) for a
// neutral platform, leaves Node built-ins to the runtime, then runs the bundle in workerd (Miniflare) and calls one function of each
// module there. It uses dorks-cloud's compatibility date and flags (its wrangler.jsonc): the one Worker that runs core has
// nodejs_compat, so core may use the Node built-ins workerd provides under it (skillRepo uses node:crypto and node:zlib).
import { readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
const nodeExternal = {
  name: "node-external",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => (builtins.has(args.path) ? { path: args.path, external: true } : undefined));
  },
};

const root = fileURLToPath(new URL("..", import.meta.url));
const modules = readdirSync(`${root}src`)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => f.slice(0, -3));
const exercised = [
  "machine",
  "box",
  "boat",
  "boatHttp",
  "boatSnapshots",
  "snapshot",
  "crypto",
  "bridgeAuth",
  "schedule",
  "normalize",
  "notifyRender",
  "skillRepo",
  "skillSource",
  "sentry",
  "sentryWatch",
  "github",
  "namespace",
  "runcloud",
  "resize",
  "theseus",
];
const unexercised = modules.filter((m) => !exercised.includes(m));
if (unexercised.length) {
  console.error(`check-workers.mjs does not call ${unexercised.join(", ")} yet: add a call for each to the worker below.`);
  process.exit(1);
}

const worker = `
${modules.map((m) => `import * as ${m} from "./src/${m}.ts";`).join("\n")}
import { Effect, Schema } from "effect";

const gzip = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
/** A one-file tarball (ustar): \`repo-sha/SKILL.md\`. */
function tarOf(text) {
  const body = new TextEncoder().encode(text);
  const h = new Uint8Array(512);
  const put = (s, at) => h.set(new TextEncoder().encode(s), at);
  put("repo-sha/SKILL.md", 0);
  put("0000644\\0", 100);
  put(body.length.toString(8).padStart(11, "0") + "\\0", 124);
  put("0", 156);
  put("ustar\\0", 257);
  const out = new Uint8Array(512 + Math.ceil(body.length / 512) * 512 + 1024);
  out.set(h);
  out.set(body, 512);
  return out;
}

export default {
  async fetch() {
    const out = {};
    out.reduce = machine.reduce({ state: "sleeping", archived: false, hasBox: true, queued: false }, { t: "user_message" }).state;
    out.box = box.isBoxNotFound(new box.BoxNotFoundError());
    const ring = { current: 1, keys: { 1: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))) } };
    const env = await crypto.encrypt(ring, "secret", "u1|purpose");
    out.crypto = await crypto.decrypt(ring, env.value, "u1|purpose");
    out.bridgeSecret = (await bridgeAuth.bridgeSecret(btoa("k".repeat(32)), "dork-1")).length > 0;
    out.nextFire = typeof schedule.nextFire({ every: "day", day: 1, time: "09:00", timezone: "Europe/Berlin" }, Date.UTC(2026, 0, 1));
    out.normalize = normalize.createNormalizer()({ type: "system", subtype: "init", session_id: "s1" })[0]?.kind;
    out.notify = typeof notifyRender.renderNotification;
    const boatFetch = async (url) =>
      Response.json(String(url).includes("/saved-snapshots/") ? { snapshot: { name: "base", status: "ready" } } : { sandbox: { id: "bx_23456789", state: "running" } });
    const call = boatHttp.makeBoatCall({ apiKey: "k", fetch: boatFetch });
    const found = await Effect.runPromise(boatHttp.getSandbox(call, "bx_23456789"));
    out.boat = found._tag === "Some" ? found.value.state : "none";
    out.boatBox = typeof boat.boatBox({ apiKey: "k", scope: "s", fetch: boatFetch, bridge: async () => ({ base64: "", sha256: "" }) }).pause;
    const driver = boatSnapshots.boatSnapshotDriver({ apiKey: "k", fetch: boatFetch });
    out.snapshot = (await Effect.runPromise(snapshot.snapshotOps(driver).getSnapshot("base")))?.status;
    const files = skillRepo.untar(await gzip(tarOf("---\\nname: demo\\ndescription: d\\n---\\n")));
    out.skillRepo = skillRepo.findSkills(files, "", "repo")[0]?.name;
    out.skillDigest = skillRepo.skillDigest([]);
    out.skillSource = skillSource.parseSkillSource("npx skills add owner/repo --skill demo").skills[0];
    out.sentry = sentry.sentryOrigin("https://sentry.example.com/");
    out.sentryWatch = sentryWatch.sentryConnectionOf({ transport: "http", headers: { Authorization: "Bearer t" } }).base;
    const gh = { fetch: async () => Response.json({ login: "octocat" }, { headers: { etag: "e1" } }), token: "t", now: Date.now };
    const viewer = await Effect.runPromise(github.getCached(gh, github.GhViewer, "/user"));
    out.github = viewer.status === 200 ? viewer.json.login : "none";
    const nsFetch = async (url) =>
      Response.json(String(url).endsWith("/DescribeInstance") ? { metadata: { instanceId: "i1", status: "RUNNING" } } : {});
    await namespace.namespaceMacBox({ token: "t", scope: "s", maxDurationMs: 60_000, fetch: nsFetch, bootstrap: async () => ({ bridgeUrl: "" }) }).resume("ns:i1");
    out.namespace = namespace.nsBoxId("i1");
    const rcFetch = async () => Response.json({ id: "ios_1", status: "active" });
    out.runcloud = (await runcloud.runcloudClient({ apiKey: "k", fetch: rcFetch }).getIos("ios_1")).status;
    out.resize = resize.growPolicy({ machineType: "small", growOnDemand: true, maxMachineType: null }, null).max;
    const sizes = new theseus.MemoryStore();
    const controller = new theseus.Controller({ boat: theseus.createBoatClient({ apiKey: "k", fetch: boatFetch }), store: sizes, policy: { dryRun: true } });
    out.theseus = typeof controller.request;
    return Response.json(out);
  },
};`;

const result = await build({
  stdin: { contents: worker, resolveDir: root, sourcefile: "worker.ts", loader: "ts" },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  mainFields: ["module", "main"],
  conditions: ["workerd", "worker", "browser", "import", "default"],
  plugins: [nodeExternal],
  logLevel: "silent",
});
const script = result.outputFiles[0].text;

const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script, compatibilityDate: "2026-11-20", compatibilityFlags: ["nodejs_compat"] }));
try {
  const res = await mf.dispatchFetch("http://core.test/");
  const body = await res.text();
  if (!res.ok) throw new Error(`worker answered ${res.status}: ${body}`);
  const out = JSON.parse(body);
  const want = {
    reduce: "waking",
    box: true,
    crypto: "secret",
    bridgeSecret: true,
    nextFire: "number",
    normalize: "session",
    notify: "function",
    boat: "running",
    boatBox: "function",
    snapshot: "ready",
    skillRepo: "demo",
    skillDigest: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    skillSource: "demo",
    sentry: "https://sentry.example.com",
    sentryWatch: "https://sentry.io",
    github: "octocat",
    namespace: "ns:i1",
    runcloud: "active",
    resize: "default",
    theseus: "function",
  };
  for (const [k, v] of Object.entries(want)) if (out[k] !== v) throw new Error(`${k}: got ${JSON.stringify(out[k])}, want ${JSON.stringify(v)}`);
  console.log(`@dorks/core runs in workerd (${(script.length / 1024).toFixed(0)} KiB bundle, nodejs_compat): ${body}`);
} finally {
  await mf.dispose();
}
