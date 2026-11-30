# Reading a run

Cloud-backed runs can return a preliminary HTTP result while Sentry is still ingesting. Use `dorks verification status <run-id>` to read the final result, or follow the pending GitHub check for a committed run.

The final result opens with the verdict and a title, then a table, one row per route, base → head: requests, p95 on the box (the
runner's own, per round), server p95 and queries per request (from Sentry, when it saw the requests), error rate, and what failed.
A route needs 5 requests in a round to be judged ("too few" otherwise); no requests at all is **neutral**, never success.

| Fails when | Means | Look with |
|---|---|---|
| a new error group in head | your change throws where base did not | `telemetry_query {kind: "errors", half: "head"}` |
| error rate per route above base by max(1 point, 2×) | a route fails more often, often only under load | `{kind: "p95", half: "head"}`, the route's failure rate |
| queries per request up by 1 and 50% or more | an N+1, a lost `include` / `join`, a cache that stopped working | `{kind: "spans", op: "db", route: "GET /x/:id", half: "head"}` |
| p95 more than 20% slower in 3 or more rounds | a slower query, more work per request, lock or pool contention | the same spans, sorted by p95 |

- **Notes** say what was missing: Sentry saw nothing (add a Sentry SDK: every SDK reads `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and
  `SENTRY_TRACES_SAMPLE_RATE`, which the box sets), both halves shared one database (no fresh branches), base borrowed head's
  `node_modules`, the span budget shrank the rounds, your service held the port and was restarted.
- **Draft** (uncommitted changes): the run tested them, but no check is posted. Commit and run again for the check.
- Under **stress**, compare the rounds: a route equal in round 1 and worse in round 3 is a load problem (locks, pool size, N+1
  multiplied by concurrency), not a slower code path.
- A p95 that flips between runs on an unchanged route is the box, not your change: say so in the PR instead of chasing it.

When it fails because of something unrelated to your change (base already fails the same way), say so in the PR body with the
run's summary; do not change unrelated code to make the check pass.
