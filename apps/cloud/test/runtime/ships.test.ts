import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { decide, deploymentStage, involveAgent, SHIP_SETTLE_MS, SHIP_VERIFY_MS } from "../../src/runtime/shipLogic.ts";

const T0 = 1_700_000_000_000;
const ship = { sha: "abcdef1234567890", baseRef: "main" };
const live = deploymentStage({ id: 1, sha: ship.sha, environment: "production" }, { state: "success", environment_url: "https://app.example.com" }, ship.sha);

test("a live deployment wakes the agent once, and the ship waits for its check until the deadline", () => {
  const first = involveAgent(undefined, [live], ship, true, T0);
  assert.deepEqual(
    first.notify.map((n) => n.kind),
    ["deployed"],
  );
  assert.match(first.notify[0].summary, /abcdef1 is live on production: https:\/\/app.example.com/);
  assert.equal(first.stages.at(-1)?.kind, "verify");
  // The pending verify keeps it watching past the settle minute.
  assert.equal(decide(T0, first.stages, T0, T0 + SHIP_SETTLE_MS * 2).status, "watching");
  const again = involveAgent(first.agent, [live], ship, true, T0 + 60_000);
  assert.equal(again.notify.length, 0, "deployed is sent once per ship");
  const late = involveAgent(first.agent, [live], ship, true, T0 + SHIP_VERIFY_MS);
  assert.equal(late.agent.verify?.state, "skipped");
  assert.equal(decide(T0, late.stages, T0, T0 + SHIP_VERIFY_MS + SHIP_SETTLE_MS).status, "shipped");
});

test("a failure wakes the agent with ship_failed, never deployed; an archived session is not woken", () => {
  const failed = { id: "run:1", kind: "workflow" as const, name: "Deploy", state: "failed" as const, url: "https://github.com/o/r/actions/runs/1" };
  const r = involveAgent(undefined, [failed, live], ship, true, T0);
  assert.deepEqual(
    r.notify.map((n) => n.kind),
    ["ship_failed"],
  );
  assert.match(r.notify[0].summary, /Deploy failed: https:\/\/github.com\/o\/r\/actions\/runs\/1/);
  assert.equal(decide(T0, r.stages, undefined, T0).status, "failed");
  assert.equal(involveAgent(undefined, [failed], ship, false, T0).notify.length, 0);
});
