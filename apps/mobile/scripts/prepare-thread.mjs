import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const web = new URL("../../web/", import.meta.url);
const dist = mkdtempSync(join(tmpdir(), "dorks-thread-"));
try {
  const built = spawnSync("pnpm", ["exec", "vp", "build", "--mode", "phone", "--outDir", dist], { cwd: web, stdio: "inherit" });
  if (built.status !== 0) throw built.error ?? new Error("Could not build the session thread.");

  let html = readFileSync(join(dist, "index.html"), "utf8");
  const scriptTag = /<script type="module"[^>]+src="\.\/([^"]+)"[^>]*><\/script>/;
  const cssTag = /<link rel="stylesheet"[^>]+href="\.\/([^"]+)"[^>]*>/;
  const script = scriptTag.exec(html)?.[1];
  const css = cssTag.exec(html)?.[1];
  if (!script || !css) throw new Error("The session thread build is missing its script or stylesheet.");
  const javascript = readFileSync(join(dist, script), "utf8").replace(/<\/script/gi, "<\\/script");
  const styles = readFileSync(join(dist, css), "utf8").replace(/<\/style/gi, "<\\/style");
  const hash = createHash("sha256").update(javascript).digest("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${hash}' 'wasm-unsafe-eval'`,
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
    .replace(scriptTag, () => `<script type="module">${javascript}</script>`)
    .replace(cssTag, () => `<style>${styles}</style>`);
  const out = new URL("../assets/generated/", import.meta.url);
  mkdirSync(out, { recursive: true });
  writeFileSync(new URL("thread.html", out), html);
} finally {
  rmSync(dist, { recursive: true, force: true });
}
