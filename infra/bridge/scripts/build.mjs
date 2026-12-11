// Bundles src/cli.ts into one self-contained file (shared schemas included), so the base snapshot only
// needs Node: copy dist/cli.mjs into the image as `dorks-bridge`.
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const outfile = process.env.DORKS_BUILD_OUT || `${root}dist/cli.mjs`; // the tests build into a temp dir of their own
// The preview overlay (overlay/overlay.ts) runs in the previewed page, not in Node: bundled for the browser first, then inlined into
// the bridge as a string the preview proxy serves (src/preview-proxy.ts).
const overlay = await build({
  entryPoints: [`${root}overlay/overlay.ts`],
  bundle: true,
  write: false,
  platform: "browser",
  target: "es2020",
  format: "iife",
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});
// `import text from "./x.md?raw"` (Vite's syntax, so the tests read the same files): the file's bytes as a string.
const raw = {
  name: "raw",
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (args) => ({ path: join(args.resolveDir, args.path.slice(0, -"?raw".length)), namespace: "raw" }));
    b.onLoad({ filter: /.*/, namespace: "raw" }, (args) => ({ contents: readFileSync(args.path, "utf8"), loader: "text" }));
  },
};
await build({
  plugins: [raw],
  define: { __DORKS_OVERLAY__: JSON.stringify(overlay.outputFiles[0].text) },
  entryPoints: [`${root}src/cli.ts`],
  outfile,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Sentry Local's SDK (src/sentryLocal.ts) loads from the checkout only when SENTRY_SPOTLIGHT is set: never in the bundle.
  external: ["@sentry/node"],
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);" },
  logLevel: "warning",
});
chmodSync(outfile, 0o755);
console.log(`built ${outfile}`);
