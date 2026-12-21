import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(siteDir, "../..");
const webDist = resolve(repoRoot, "apps/web/dist/client");
const outDir = resolve(siteDir, "dist/_webapp");

const env = {
  ...process.env,
  VITE_BASE: "/_webapp/",
  ...(process.env.PUBLIC_CLOUD_URL && !process.env.VITE_CLOUD_URL ? { VITE_CLOUD_URL: process.env.PUBLIC_CLOUD_URL } : {}),
};

execFileSync("pnpm", ["--filter", "@dorks/web", "build"], { cwd: repoRoot, env, stdio: "inherit" });
rmSync(outDir, { recursive: true, force: true });
cpSync(webDist, outDir, { recursive: true });
console.log(`Copied @dorks/web build to ${outDir}`);
