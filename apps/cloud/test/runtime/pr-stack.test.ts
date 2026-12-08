import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { stackView } from "../../src/runtime/prState.ts";

const member = (number: number, head: string, base: string, extra: Record<string, unknown> = {}) => ({
  number,
  title: `PR ${number}`,
  html_url: `https://github.com/acme/web/pull/${number}`,
  state: "open",
  draft: false,
  merged_at: null,
  head: { ref: head },
  base: { ref: base },
  ...extra,
});

test("a GitHub stack reads bottom first, each PR with the state GitHub gives it", () => {
  const view = stackView("acme/web", 670, {
    number: 670,
    open: false,
    pull_requests: [member(667, "a", "main", { state: "closed", merged_at: "2026-12-03T20:22:21Z" }), member(668, "b", "a", { draft: true }), member(669, "c", "b", { state: "closed" })],
  });
  assert.deepEqual(
    view?.prs.map((p) => [p.number, p.state, p.draft, p.baseRef]),
    [
      [667, "merged", false, "main"],
      [668, "open", true, "a"],
      [669, "closed", false, "b"],
    ],
  );
  assert.equal(view?.number, 670);
});

test("a stack GitHub did not return (an error, a rate limit) is no stack", () => {
  assert.equal(stackView("acme/web", 670, null), undefined);
  assert.equal(stackView("acme/web", 670, { pull_requests: [] }), undefined);
});
