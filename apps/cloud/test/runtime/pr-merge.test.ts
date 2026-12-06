import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { changeSet } from "../../src/runtime/prChanges.ts";

const file = (filename: string, patch?: string, extra: Record<string, unknown> = {}) => ({ filename, status: "modified", changes: patch ? 2 : 0, sha: "b".repeat(40), patch, ...extra });

test("the base coming in keeps a PR's changes: hunk positions and context move, its own lines do not", () => {
  const before = changeSet([file("a.ts", "@@ -1,3 +1,3 @@\n ctx\n-old\n+new"), file("b.ts", "@@ -10,2 +10,3 @@\n x\n+added")]);
  const after = changeSet([file("b.ts", "@@ -14,2 +14,3 @@\n y\n+added"), file("a.ts", "@@ -5,3 +5,3 @@\n other\n-old\n+new")]);
  assert.ok(before);
  assert.equal(after, before);
});

test("a new change of the PR's own, or one GitHub cannot show, is not the same", () => {
  const before = changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+new")]);
  assert.notEqual(changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+newer")]), before);
  assert.notEqual(changeSet([file("a.ts", "@@ -1 +1 @@\n-old\n+new"), file("c.ts", "@@ -0,0 +1 @@\n+x")]), before);
  assert.equal(changeSet([file("big.ts", undefined, { changes: 5000 })]), undefined);
  assert.equal(changeSet(Array.from({ length: 300 }, (_, i) => file(`f${i}`, "+x"))), undefined);
  assert.ok(changeSet([file("logo.png")])?.includes("blob"));
});
