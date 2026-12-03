import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const configPath = "wrangler.production.generated.json";
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--dry-run")) throw new Error("Usage: pnpm run deploy [--dry-run]");
const dryRun = args[0] === "--dry-run";
const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

function wrangler(args, capture = false) {
  return execFileSync("pnpm", ["exec", "wrangler", ...args], { cwd, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit" });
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

const file = new URL(`../${configPath}`, import.meta.url);
writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600, flag: "wx" });
try {
  const useConfig = ["--config", configPath];
  if (!dryRun) wrangler(["d1", "migrations", "apply", "DB", "--remote", ...useConfig]);
  wrangler(["deploy", ...useConfig, ...(dryRun ? ["--dry-run"] : [])]);
} finally {
  rmSync(file);
}
