import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { refreshAt, refreshDue, RETRY_LATER_MS, RETRY_MS, SETTLE_MS } from "../../src/runtime/buildDrift.ts";

// A day of the minute cron (refreshDriftedBuilds) against one build, with the same bookkeeping the Worker does: a merge moves drift_at,
// a try sets refresh_at, a successful image run clears drift that merged before it started and the failure count, a failed one counts.
const MIN = 60_000;
const HOUR = 60 * MIN;
const RUN_MS = 15 * MIN;

function simulate(o: { merges: number[]; until: number; fails?: (n: number) => boolean }) {
  const s = { driftAt: null as number | null, refreshAt: null as number | null, failures: 0 };
  let run: { startedAt: number; n: number } | null = null;
  const starts: number[] = [];
  let overlap = false;
  for (let t = 0; t <= o.until; t += MIN) {
    if (run && t - run.startedAt >= RUN_MS) {
      if (o.fails?.(run.n)) {
        s.failures++;
        s.refreshAt = t;
      } else {
        if (s.driftAt != null && s.driftAt <= run.startedAt) s.driftAt = null;
        s.failures = 0;
      }
      run = null;
    }
    for (const m of o.merges) if (m === t) s.driftAt = Math.max(s.driftAt ?? 0, t);
    if (refreshDue({ ...s, running: !!run }, t)) {
      if (run) overlap = true;
      s.refreshAt = t;
      run = { startedAt: t, n: starts.length };
      starts.push(t);
    }
  }
  return { starts, overlap, s };
}

test("two lockfile merges hours apart on the same day each rebuild, once merges settle", () => {
  const { starts, s } = simulate({ merges: [9 * HOUR, 14 * HOUR], until: 20 * HOUR });
  assert.deepEqual(starts, [9 * HOUR + SETTLE_MS, 14 * HOUR + SETTLE_MS]);
  assert.equal(s.driftAt, null, "the image is current again");
});

test("merges within ten minutes of each other are one rebuild", () => {
  const { starts } = simulate({ merges: [9 * HOUR, 9 * HOUR + 4 * MIN, 9 * HOUR + 9 * MIN], until: 12 * HOUR });
  assert.deepEqual(starts, [9 * HOUR + 9 * MIN + SETTLE_MS]);
});

test("a merge during a run starts one more rebuild after it, never a second run beside it", () => {
  const first = 9 * HOUR + SETTLE_MS;
  const { starts, overlap, s } = simulate({ merges: [9 * HOUR, first + 5 * MIN], until: 12 * HOUR });
  assert.equal(overlap, false);
  // The second merge settles at first + 15 min, the minute the first run ends.
  assert.deepEqual(starts, [first, first + RUN_MS]);
  assert.equal(s.driftAt, null);
  assert.equal(refreshDue({ driftAt: 0, refreshAt: null, failures: 0, running: true }, HOUR), false);
});

test("a failing build retries after an hour three times, then once a day", () => {
  const { starts, overlap } = simulate({ merges: [0], until: 3 * 24 * HOUR, fails: () => true });
  assert.equal(overlap, false);
  const first = SETTLE_MS;
  const fail = (start: number) => start + RUN_MS;
  const expected = [first];
  for (let i = 0; i < 3; i++) expected.push(fail(expected[expected.length - 1]) + RETRY_MS);
  while (fail(expected[expected.length - 1]) + RETRY_LATER_MS <= 3 * 24 * HOUR) expected.push(fail(expected[expected.length - 1]) + RETRY_LATER_MS);
  assert.deepEqual(starts, expected);
  assert.equal(starts.length, 6, "four tries on the first day, then one a day");
});

test("a success after failures ends the backoff: the next merge rebuilds as soon as it settles", () => {
  const { starts } = simulate({ merges: [0, 10 * HOUR], until: 12 * HOUR, fails: (n) => n === 0 });
  assert.deepEqual(starts, [SETTLE_MS, SETTLE_MS + RUN_MS + RETRY_MS, 10 * HOUR + SETTLE_MS]);
});

test("refreshAt: when the next try may start", () => {
  assert.equal(refreshAt({ driftAt: null, refreshAt: null, failures: 0 }), null);
  assert.equal(refreshAt({ driftAt: HOUR, refreshAt: 0, failures: 0 }), HOUR + SETTLE_MS, "a healthy build has no daily cap");
  assert.equal(refreshAt({ driftAt: HOUR, refreshAt: 2 * HOUR, failures: 1 }), 3 * HOUR);
  assert.equal(refreshAt({ driftAt: HOUR, refreshAt: 2 * HOUR, failures: 4 }), 2 * HOUR + RETRY_LATER_MS);
  assert.equal(refreshAt({ driftAt: 5 * HOUR, refreshAt: 2 * HOUR, failures: 1 }), 5 * HOUR + SETTLE_MS, "a new merge still settles first");
});
