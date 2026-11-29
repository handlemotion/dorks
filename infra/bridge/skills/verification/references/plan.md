# .dorks/verification.json

The repository's plan, reviewed in the PR like any code. Each field overrides the build's Verification (set on the build's page, or
proposed with `machine_draft` `verification`); without either, the run starts the build's only service with a port.

```json
{
  "service": "api",
  "ready": "/health",
  "setup": "pnpm install --frozen-lockfile",
  "migrate": "pnpm db:migrate",
  "seed": "node .dorks/seed.mjs",
  "load": [".dorks/load/*.json", { "path": "/api/items/7", "route": "/api/items/:id", "weight": 3 }],
  "rounds": 3,
  "requests": 200,
  "concurrency": 4,
  "profile": "steady"
}
```

| Field | What | Default |
|---|---|---|
| `service` | a build service by name (`service_list`), or `{command, port, cwd?, ready?}` | the build's only service with a port |
| `ready` | a path that answers below 500 once the service is up | `/` |
| `setup` | runs once per checkout; again only when it or a lockfile changes | none (base borrows head's `node_modules` when the lockfiles match and it is not a workspace) |
| `migrate` | runs on each half's own branch, base's in base's checkout | none |
| `seed` | head's, run before each half on its branch | none |
| `load` | inline requests, and files: `*.mjs` scripts or `*.json` lists | the tool's `paths`, then `.dorks/load/*.mjs` and `*.json` |
| `rounds` | rounds per half, 1 to 10 | 3 |
| `requests` | per round, 10 to 5000 (fewer when the box's span budget is short) | 200 |
| `concurrency` | requests in flight, 1 to 32 | 4 |
| `profile` | `steady`, or `stress`: each round doubles the concurrency, at most 64 | `steady` |

## Getting it right

- Check what the build has first: `service_list` (names, ports, commands) and `machine_get` (the build's Verification).
- The service must read `PORT` or listen on the plan's port: base and head start on the same one, one after the other.
- `ready` should not touch the database when the app can start before migrations; `/health` usually does not.
- Run `verification_run` once after writing the plan. A `PlanError` says which field is wrong.
- Base reads its own `.dorks/verification.json` when it has one, so a PR that changes the plan still runs base as base was.
- A monorepo (pnpm, npm or yarn workspaces) needs a `setup`: base cannot borrow head's linked packages.

## When to propose it for the build instead

When every session in this repository should get the same run with no file in the repository, propose `verification` in a machine
draft (machine-setup skill): `service`, `ready`, `load` (the main read routes), and for data `envVar`, `orm`, `migrations` and
`evidence` (the files you read them from). Never a URL or a password.
