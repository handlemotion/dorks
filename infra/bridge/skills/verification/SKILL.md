# Verification

The Verification runs your PR's base and your change on this box, one after the other, on the same port, each against a fresh copy
of scrubbed production data, with the same load. It compares new error groups, error rate, queries per request and p95 per route.
Committed, it posts the `Dorks / Verification` check on the head commit. It is the closest this box gets to production: real schema,
real row counts, real query plans, real traffic shape.

## The fastest run

Call `verification_run` with the routes your change touches:

```json
{ "paths": ["/api/items", "/api/items/7"] }
```

That needs no setup when the build has one service with a port, or a Verification that names one. Read the result (below) before you
open the PR.

## Make it faithful, in this order

1. **Real traffic.** When the user or the repository can give production traffic (an access log, a HAR, a Sentry export), turn it
   into the load with `verification_traffic` (see [load](references/load.md)). The run then replays what production actually serves,
   weighted by share, instead of the two paths you guessed. Keep the raw file outside the repository; commit only the load it writes.
2. **Real data.** On a Teams box the database is already a branch of scrubbed production. When it is not (`telemetry_query` and the
   SessionStart line say what the box has), seed realistic data: the prod-like-data skill (skill://prod-like-data/SKILL.md).
3. **Real load.** `profile: "stress"` doubles the concurrency each round (4, 8, 16 by default; at most 64), the same for base and
   head. Use it when the change touches a query, a lock, a pool, a cache or anything on the hot path. A route that only regresses at
   the higher rounds breaks under load.
4. **Keep it.** Write `.dorks/verification.json` so every session's run is the same (see [plan](references/plan.md)), or propose it for
   the whole build with the machine-setup skill (`machine_draft` `verification`).

## Reading the result

Follow the run through its final verdict before wrapping up. If the result is preliminary, use
`dorks verification status <run-id>` to check again. Correct recoverable failures and rerun.

See [results](references/results.md). In short:

- **failure**: fix it. A new error group is a crash your change introduced; queries per request up 50% or more is usually an N+1;
  p95 more than 20% slower in 3 or more rounds is real. `telemetry_query` with `half: "head"` and `kind: "errors"` or `"spans"`
  shows where.
- **neutral**: something was missing (no Sentry SDK, no data source, too few requests). The note says what; fix it when it is cheap.
- **success**: say so in the PR body with the run's one-line summary.

## Rules

- Only GET and HEAD are sent unless the team allows writes: scrubbed data is safe to write, but the app's mail, payments and webhooks
  are real. If the policy blocks a write, keep it in place. Run Verification on an affected read route when one exists and
  exercise the write against a running development service with isolated test data. Report which load coverage remains blocked.
- Never put production data, a connection string or a token in a load file, a seed, a fixture or a commit. `verification_traffic`
  sanitizes traffic; data goes through the prod-like-data skill.
- Do not loop on a flaky p95: run once more with `rounds: 5`; if it still flips, say so instead of retrying.
