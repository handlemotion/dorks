import { spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = new URL("../../../", import.meta.url);
const prepare = fileURLToPath(new URL("./prepare-thread.mjs", import.meta.url));
const sources = ["apps/web/src/", "apps/web/public/", ...["client", "core", "onboarding", "shared", "ui"].map((name) => `packages/${name}/src/`)];

let timer;
for (const source of sources) {
  watch(new URL(source, repo), { recursive: true }, (_event, file) => {
    // The router generator updates this file during the build itself.
    if (file !== "routeTree.gen.ts") scheduleBuild();
  });
}
watch(new URL("apps/web/", repo), (_event, file) => {
  if (file === "index.html" || file === "vite.config.ts") scheduleBuild();
});
console.log("Watching the session thread and its workspace sources.");

function scheduleBuild() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const build = spawnSync(process.execPath, [prepare], { stdio: "inherit" });
    if (build.status === 0) console.log("Session thread rebuilt. Reload the Expo app to see the changes.");
    else console.error("Session thread build failed. Watching for the next edit.", build.error ?? "");
  }, 250);
}
