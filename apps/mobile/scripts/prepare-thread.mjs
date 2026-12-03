import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The thread is one local document, but parsing all of the web app's code before the first message would cost each chat
// hundreds of milliseconds: the grammars, diagrams and math it can load make up most of it. So every chunk of the split build is
// kept in the document as inert text, and a small loader turns a chunk into a module (a blob: URL) only when it is first imported.
// A chunk's static imports become blob: URLs written into its text (the static graph is acyclic); dynamic imports call the loader.
const web = new URL("../../web/", import.meta.url);
const dist = mkdtempSync(join(tmpdir(), "dorks-thread-"));
try {
  const built = spawnSync("pnpm", ["exec", "vp", "build", "--mode", "phone", "--outDir", dist], { cwd: web, stdio: "inherit" });
  if (built.status !== 0) throw built.error ?? new Error("Could not build the session thread.");

  let html = readFileSync(join(dist, "index.html"), "utf8");
  const scriptTag = /<script type="module"[^>]+src="\.\/assets\/([^"]+)"[^>]*><\/script>/;
  const cssTag = /<link rel="stylesheet"[^>]+href="\.\/([^"]+)"[^>]*>/;
  const entry = scriptTag.exec(html)?.[1];
  const css = cssTag.exec(html)?.[1];
  if (!entry || !css) throw new Error("The session thread build is missing its script or stylesheet.");

  const assets = join(dist, "assets");
  const names = new Set(readdirSync(assets).filter((name) => name.endsWith(".js")));
  const graph = {};
  const chunks = new Map();
  for (const name of names) {
    const deps = new Set();
    const code = readFileSync(join(assets, name), "utf8").replace(/(?:(?<![\w$.])(import\())?(["'`])\.\/([\w.-]+\.js)\2/g, (match, dynamic, quote, target) => {
      if (!names.has(target)) return match;
      if (dynamic) return `import(__dorksChunk(${quote}${target}${quote})`;
      deps.add(target);
      return `${quote}dorks-chunk:${target}${quote}`;
    });
    graph[name] = [...deps];
    chunks.set(name, `<script type="text/x-dorks-chunk" data-chunk="${name}">${code.replace(/<\/script/gi, "<\\/script")}</script>`);
  }
  assertAcyclic(graph);

  const loader = `(() => {
  const graph = ${JSON.stringify(graph)};
  const urls = new Map();
  const url = (name) => {
    let href = urls.get(name);
    if (href) return href;
    let code = document.querySelector('script[data-chunk="' + name + '"]').text;
    for (const dep of graph[name]) code = code.replaceAll("dorks-chunk:" + dep, url(dep));
    href = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    urls.set(name, href);
    return href;
  };
  window.__dorksChunk = url;
  const script = document.createElement("script");
  script.type = "module";
  script.src = url(${JSON.stringify(entry)});
  document.body.append(script);
})();`;
  const styles = readFileSync(join(dist, css), "utf8").replace(/<\/style/gi, "<\\/style");
  const hash = createHash("sha256").update(loader).digest("base64");
  const csp = [
    "default-src 'none'",
    // blob: is the loader's chunks; only script already running in the document can mint one.
    `script-src 'sha256-${hash}' blob: 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "img-src https: http: data: blob:",
    "frame-src https: http: about:",
    "connect-src https: http: blob: data:",
    "worker-src blob:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  html = html
    .replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`)
    .replace(/<link rel="icon"[^>]+>/, "")
    // No zoom into a focused field: the thread's fields are under the 16px at which iOS stops zooming.
    .replace('content="width=device-width, initial-scale=1"', 'content="width=device-width, initial-scale=1, maximum-scale=1"')
    .replace(scriptTag, "")
    .replace(cssTag, () => `<style>${styles}</style>`)
    .replace("</body>", () => `${[...chunks.values()].join("")}<script>${loader}</script></body>`);
  const out = new URL("../assets/generated/", import.meta.url);
  mkdirSync(out, { recursive: true });
  writeFileSync(new URL("thread.html", out), html);
} finally {
  rmSync(dist, { recursive: true, force: true });
}

function assertAcyclic(graph) {
  const state = new Map();
  const visit = (name, path) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "open") throw new Error(`The session thread's chunks import each other in a cycle: ${[...path, name].join(" -> ")}`);
    state.set(name, "open");
    for (const dep of graph[name]) visit(dep, [...path, name]);
    state.set(name, "done");
  };
  for (const name of Object.keys(graph)) visit(name, []);
}
