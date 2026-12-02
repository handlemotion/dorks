import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { describeStall } from "../../src/runtime/stallStage.ts";

test("a stalled create says how far it got", () => {
  assert.equal(describeStall({ hasBox: false, bridgeConnected: false }, null).stage, "no_box");
  assert.equal(describeStall({ hasBox: true, bridgeConnected: true }, null).stage, "bridge_never_ready");
  const ws = describeStall({ hasBox: true, bridgeConnected: false }, { sandbox: "running", bridge: "running", transport: "unset" });
  assert.equal(ws.stage, "bridge_never_connected");
  assert.match(ws.message, /wrong connection mode/, "the 2026-11-26 outage: a bridge on the WebSocket transport in a cloud box");
  assert.match(describeStall({ hasBox: true, bridgeConnected: false }, { sandbox: "running", bridge: "stopped", transport: null }).message, /not running/);
  assert.doesNotMatch(describeStall({ hasBox: true, bridgeConnected: false }, { sandbox: "running", bridge: "running", transport: "s2" }).message, /wrong|not running/);
});
