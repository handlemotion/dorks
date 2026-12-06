import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { changeSet } from "../../src/runtime/prChanges.ts";

const file = (filename: string, patch?: string, extra: Record<string, unknown> = {}) => ({ filename, status: "modified", changes: patch ? 2 : 0, sha: "b".repeat(40), patch, ...extra });

test("the base coming in above a PR's edits keeps its changes: hunk positions move, its lines and their context do not", () => {
  const before = changeSet([file("a.ts", "@@ -1,3 +1,3 @@\n ctx\n-old\n+new"), file("b.ts", "@@ -10,2 +10,3 @@\n x\n+added")]);
  const after = changeSet([file("b.ts", "@@ -14,2 +14,3 @@\n x\n+added"), file("a.ts", "@@ -5,3 +5,3 @@ function f() {\n ctx\n-old\n+new")]);
  assert.ok(before);
  assert.equal(after, before);
});

test("an edit moved to other lines, a new change of the PR's own, or one GitHub cannot show, is not the same", () => {
  const publicRoute = changeSet([file("routes.ts", "@@ -1,3 +1,3 @@\n function publicRoute() {\n-  return false\n+  return true")]);
  assert.notEqual(changeSet([file("routes.ts", "@@ -9,3 +9,3 @@\n function adminRoute() {\n-  return false\n+  return true")]), publicRoute);
  const before = changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+new")]);
  assert.notEqual(changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+newer")]), before);
  assert.notEqual(changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+new"), file("c.ts", "@@ -0,0 +1 @@\n+x")]), before);
  assert.equal(changeSet([file("big.ts", undefined, { changes: 5000 })]), undefined);
  assert.equal(changeSet(Array.from({ length: 300 }, (_, i) => file(`f${i}`, "+x"))), undefined);
  assert.ok(changeSet([file("logo.png")])?.includes("blob"));
});
