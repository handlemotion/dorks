import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { baseOf, sameBase } from "../../src/runtime/baseSnapshotId.ts";

// Teams build images are layered on the base snapshot and go stale when it changes (builds.ts staleness). Dorks' base reaches a team
// through a share code, and sharing the same snapshot again makes a new code: that must not make every team's images stale.
const env = (share: string) => ({ CLOUD_BOAT_SNAPSHOT: "dorks-cloud-6565aab2-c859bc53", BOAT_BASE_SHARE: share });

test("a re-shared code is the same base: images stay current; a new snapshot makes them stale", () => {
  const first = baseOf(env("bsh_first_code_aaaaaaaaaaaaaaaa"), undefined)!;
  const reshared = baseOf(env("bsh_second_code_bbbbbbbbbbbbbbb"), undefined)!;
  assert.equal(first.from, "bsh_first_code_aaaaaaaaaaaaaaaa", "Boat's from is the code");
  assert.equal(first.id, "dorks-cloud-6565aab2-c859bc53", "image_base is the snapshot's name");
  const now = { snapshot: reshared.id, from: reshared.from };
  assert.ok(sameBase(first.id, now), "an image made before the re-share is current");
  assert.ok(sameBase("bsh_second_code_bbbbbbbbbbbbbbb", now), "an image recorded with the current code is current");
  const moved = baseOf({ CLOUD_BOAT_SNAPSHOT: "dorks-cloud-0123abcd-c859bc53", BOAT_BASE_SHARE: "bsh_third_code_ccccccccccccccccc" }, undefined)!;
  assert.ok(!sameBase(first.id, { snapshot: moved.id, from: moved.from }), "a new snapshot (the pin moved) makes it stale");
});

test("the team's own snapshot overrides Dorks' and is its own identity; none published and none set: no base", () => {
  assert.deepEqual(baseOf(env("bsh_x_code_aaaaaaaaaaaaaaaaaaaa"), "my-own-base"), { from: "my-own-base", label: "my-own-base", id: "my-own-base", managed: false });
  assert.equal(baseOf({ CLOUD_BOAT_SNAPSHOT: "dorks-cloud-x", BOAT_BASE_SHARE: "" }, undefined), null);
});
