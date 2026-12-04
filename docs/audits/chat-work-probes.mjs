import { equal, deepEqual } from "node:assert/strict";
import { pathToFileURL } from "node:url";

const { groupWork } = await import(pathToFileURL(process.argv[2]));
const assistant = (id, text = id, at = 105) => ({ kind: "assistant", id, text, at });
const tool = { kind: "tool", id: "tool", at: 110 };
const error = { kind: "notice", level: "error", text: "failed" };
const turn = (at, durationMs, outcome = "done", finalId) => ({ kind: "turn", at, durationMs, outcome, finalId });
const first = assistant("first");
const last = assistant("last");
const split = { work: [first, tool], answer: [last] };
const cases = {
  timestamped() {
    deepEqual(groupWork([first, tool, last], 100, { at: 150 }), { parts: [split], durationMs: 50, live: [] });
  },
  untimestamped() {
    deepEqual(groupWork([first, tool, last], undefined, {}), { parts: [split], durationMs: 0, live: [] });
  },
  whitespace() {
    const empty = assistant("empty", " \t\n");
    deepEqual(groupWork([first, tool, empty], 100, { at: 150 }).parts, [{ work: [tool, empty], answer: [first] }]);
  },
  errors() {
    deepEqual(groupWork([first, error, last], 100, { at: 150 }).parts, [{ work: [first], answer: [error, last] }]);
  },
  toolOnly() {
    deepEqual(groupWork([tool], 100, { at: 150 }), { parts: [{ work: [tool], answer: [] }], durationMs: 50, live: [] });
  },
  active() {
    deepEqual(groupWork([first, tool], 100), { parts: [], durationMs: 0, live: [first, tool] });
  },
  finalAndStop() {
    const done = turn(140, 50, "done", first.id);
    const stop = turn(170, 20, "stopped");
    const result = groupWork([first, tool, last, done, tool, last, stop], 100);
    deepEqual(result.parts, [
      { work: [], answer: [first, tool, last] },
      { work: [tool], answer: [last, stop] },
    ]);
    equal(result.durationMs, 60);
  },
  durations() {
    const done = turn(140, 80);
    deepEqual(groupWork([first, done, assistant("after", "after", 160)], 100, { at: 200 }).durationMs, 80);
    equal(groupWork([first, done, assistant("after", "after", 160)], 100, { at: 120 }).durationMs, 40);
  },
};
for (const [name, run] of Object.entries(cases)) {
  try {
    run();
    console.log(name, "PASS");
  } catch {
    console.log(name, "FAIL");
  }
}
