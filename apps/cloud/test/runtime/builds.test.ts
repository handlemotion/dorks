import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vite-plus/test";
import { appendLog, hashSpec, LOG_MAX, logFrom, redactor, setupFiles, specOf } from "../../src/runtime/buildSpec.ts";
import { driftReason, isSetupFile } from "../../src/runtime/buildDrift.ts";

const spec = specOf({ machineType: "large", setupScript: "apt-get install -y jq", repos: [{ repo: "Acme/Web", branch: "main" }], services: [{ name: "web", command: "pnpm dev", port: 3000 }] }, [
  { name: "B", buildTime: true },
  { name: "A", buildTime: true },
  { name: "RUNTIME", buildTime: false },
]);

test("the spec hash is apps/server's (sha256 of the same canonical JSON), so an approval means the same on both servers", async () => {
  assert.deepEqual(spec.buildTimeVars, ["A", "B"]);
  const canonical = JSON.stringify(["large", "apt-get install -y jq", [["acme/web", "main", null]], ["A", "B"], [["web", "pnpm dev", null, 3000, false]]]);
  assert.equal(await hashSpec(spec), createHash("sha256").update(canonical).digest("hex"));
  // No services: the hash a build had before services existed.
  const plain = { ...spec, services: [] };
  assert.equal(
    await hashSpec(plain),
    createHash("sha256")
      .update(JSON.stringify(["large", "apt-get install -y jq", [["acme/web", "main", null]], ["A", "B"]]))
      .digest("hex"),
  );
});

test("redaction covers a secret and its base64", () => {
  const r = redactor(["s3cret-value", "abc"]);
  assert.equal(r(`x s3cret-value y ${Buffer.from("s3cret-value").toString("base64").replace(/=+$/, "")} abc`), "x [redacted] y [redacted] abc");
});

test("the setup exports build-time values from a 0600 file it deletes, then runs the script, each repo's and the services", () => {
  const { files, script } = setupFiles({ ...spec, repos: [{ repo: "acme/web", setupScript: "pnpm i" }] }, { A: "it's" });
  const run = files.find(([p]) => p === script)![1];
  assert.equal(files.find(([p]) => p.endsWith("/env"))![1], "A='it'\\''s'\n");
  assert.ok(run.indexOf("rm -f /tmp/dorks-build/env") < run.indexOf("bash -e /tmp/dorks-build/setup.sh"));
  assert.match(run, /COREPACK_ENABLE_DOWNLOAD_PROMPT/);
  assert.match(run, /cd '\/home\/user\/work\/acme\/web' && bash -e \/tmp\/dorks-build\/repo-0\.sh/);
  assert.match(run, /service-check 'web' '\/home\/user\/work' '3000'/);
  const serviceCheck = files.find(([p]) => p.endsWith("/service-check"))![1];
  assert.match(serviceCheck, /deps_temp_\*/);
});

test("the log keeps its last 256 KB, and reading from an offset before that window starts at the window", () => {
  let log = "";
  let bytes = 0;
  for (let i = 0; i < 300; i++) {
    const chunk = `line ${i} ${"é".repeat(500)}\n`;
    log = appendLog(log, chunk);
    bytes += Buffer.byteLength(chunk);
  }
  assert.ok(Buffer.byteLength(log) <= LOG_MAX);
  assert.equal(logFrom(log, bytes, 0), log);
  assert.equal(logFrom(log, bytes, bytes), "");
  const last = `line 299 ${"é".repeat(500)}\n`;
  assert.equal(logFrom(log, bytes, bytes - Buffer.byteLength(last)), last);
});

test("drift: lockfiles, toolchain pins and container files rebuild an image; source, docs and look-alikes do not", () => {
  for (const p of [
    "pnpm-lock.yaml",
    "apps/web/package-lock.json",
    ".nvmrc",
    "Cargo.lock",
    "requirements-dev.txt",
    "Dockerfile",
    "infra/api.Dockerfile",
    "docker-compose.yml",
    "compose.dev.yaml",
    ".devcontainer/devcontainer.json",
    "rust-toolchain.toml",
  ])
    assert.ok(isSetupFile(p), p);
  for (const p of ["src/index.ts", "README.md", "docs/pnpm-lock.yaml.md", "package.json", "test/compose.test.ts", ".dorks/verification.json", "lockfile.ts"]) assert.ok(!isSetupFile(p), p);
  assert.equal(driftReason({ files: ["acme/web: pnpm-lock.yaml"], prs: ["acme/web#4"] }), "pnpm-lock.yaml changed in a merged pull request since this image was made.");
  assert.equal(
    driftReason({ files: ["acme/web: pnpm-lock.yaml", "acme/web: .nvmrc", "acme/api: go.sum"], prs: ["acme/web#4", "acme/api#9"] }),
    "pnpm-lock.yaml, .nvmrc and 1 more changed in 2 merged pull requests since this image was made.",
  );
});
