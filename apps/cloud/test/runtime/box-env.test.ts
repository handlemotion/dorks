import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { boxEnv } from "../../src/runtime/boxEnv.ts";

test("a cloud session's box runs its bridge on the s2 transport, pointed at this Worker", () => {
  const env = boxEnv({ sessionId: "s1", bridgeSecret: "sec", workerUrl: "https://api.dorks.build/" });
  assert.equal(env.DORKS_TRANSPORT, "s2", "without it the bridge waits for a server to dial in and the session never leaves creating");
  assert.equal(env.DORKS_WORKER_URL, "https://api.dorks.build");
  assert.equal(env.DORK_ID, "s1");
  assert.equal(env.BRIDGE_SECRET, "sec");
});

test("no Worker URL refuses the create instead of booting a bridge that cannot reach anything", () => {
  assert.throws(() => boxEnv({ sessionId: "s1", bridgeSecret: "sec", workerUrl: undefined }));
  assert.throws(() => boxEnv({ sessionId: "s1", bridgeSecret: "sec", workerUrl: "api.dorks.build" }));
});
