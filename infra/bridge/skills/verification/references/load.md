# Load: what the run sends

In order: the tool's `paths`, then the plan's `load` (inline requests and files), else every `.dorks/load/*.mjs` and
`.dorks/load/*.json`. A request is `{path, route?, method?, weight?}`. `route` names the parameterized route (`/items/:id`) the
way the framework and Sentry name it, so the box's numbers line up with the traces. `weight` is relative (0.1 to 100).

## From production traffic (the most faithful)

`verification_traffic {file}` (or `dorks verification traffic <file>`) reads:

| Format | Where people get it |
|---|---|
| nginx / Apache access log (common or combined) | `kubectl logs`, a log drain, the load balancer's logs |
| HAR | the browser's Network tab, "Save all as HAR", on the production site |
| NDJSON request log | Vercel, Fly, Render or Cloudflare log exports, pino or winston JSON logs (`method`, `url` or `path`, `status`) |
| Sentry export | Discover or Explore, `transaction` / `http.method` / `http.url` columns, CSV turned to JSON, or the API's `{data: [...]}` |

It keeps GET and HEAD with a 2xx or 3xx status, drops static files, drops every request with an email, a token, a key, a phone
number or an IP address in its path, strips query parameters with a sensitive name (`token`, `email`, `session`, `q`, `search`,
`name`…) or a personal value, and never reads headers, cookies, bodies, hosts or client addresses. It groups by route (numbers
become `:id`, UUIDs `:uuid`; a Sentry transaction name wins), keeps the 30 busiest routes with up to 3 concrete paths each, weights
them by share, scans the result again, and writes `.dorks/load/traffic.json` only when nothing personal is left.

Then:

1. Read the file it wrote. Remove any path that still identifies a customer to you (a slug that is a company name, for example).
2. Keep the raw export out of the repository (`/tmp`), and delete it when you are done.
3. Commit `.dorks/load/traffic.json` with your change: reviewers see exactly what was replayed.

A route needs 5 requests in a round to be judged. With 30 routes the quiet ones get fewer at the default 200 a round: pass
`requests: 1000`, or keep fewer routes with `top`.

The concrete ids in the paths come from production. The box's data is a scrubbed copy, so they usually exist; a route that answers
404 everywhere on the box means its ids were not kept: give it a path the seed creates.

## Load scripts (for flows)

A `.mjs` file exports a list, or a function the runner calls again and again with a small client until the round's count is sent:

```js
// .dorks/load/browse.mjs: list, then open what the list returned, the way a user does
export default async (http) => {
  const list = JSON.parse((await http.get("/api/items?limit=20")).body);
  const item = list.items[Math.floor(Math.random() * list.items.length)];
  if (item) await http.get(`/api/items/${item.id}`, { route: "/api/items/:id" });
};
```

Writes (`http.request("POST", …)`) are refused unless the team allows them.

## Stress

`profile: "stress"` (tool argument or plan field) runs round 1 at the plan's concurrency, then doubles it each round (4, 8, 16, at
most 64). Base and head get the same round for round, so the comparison stays fair. The total number of requests does not change,
so it costs no more of the span budget. Raise `rounds` to 4 or 5 to reach 32 or 64 in flight. Past what the box's CPU can serve,
both halves slow alike: look at the difference, not the absolute numbers.
