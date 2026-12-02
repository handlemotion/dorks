import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { parseBuildPreviewEnv, PreviewEnvSpecError } from "../../src/prodlike/previewEnvSpec.ts";

const services = [{ name: "web", port: 5173 }, { name: "worker" }];

test("a build's Verification: checked against its services, never a credential, empty fields left out", () => {
  assert.deepEqual(parseBuildPreviewEnv({ service: "web", ready: "/health", load: [{ path: "/items/7", route: "/items/:id", weight: 3 }], orm: "" }, services), {
    service: "web",
    ready: "/health",
    load: [{ path: "/items/7", route: "/items/:id", weight: 3 }],
  });
  assert.throws(() => parseBuildPreviewEnv({ service: "api" }, services), /no service "api" \(it has web, worker\)/);
  assert.throws(() => parseBuildPreviewEnv({ service: "worker" }, services), /"worker" has no port/);
  assert.throws(() => parseBuildPreviewEnv({ migrations: "psql postgres://app:s3cret@prod.example.com/db -f m.sql" }, services), /Never put a connection string/);
  assert.throws(() => parseBuildPreviewEnv({ load: [{ path: "items" }] }, services), PreviewEnvSpecError);
  assert.throws(() => parseBuildPreviewEnv({ envVar: "database_url" }, services), /previewEnv\.envVar/);
  assert.throws(() => parseBuildPreviewEnv({ surprise: 1 }, services), PreviewEnvSpecError);
  assert.equal(parseBuildPreviewEnv(null, services), null);
  assert.equal(parseBuildPreviewEnv({}, services), null);
});
