# Model roster: which model a dork picks for each task

Each member has a **model roster**: the models their dorks may use, what each is best at, the efforts to run it at, and hard rules
("Claude writes all code", "no max reasoning"). Dorks start every worker on the roster's pick for that kind of task, and run
themselves on its orchestration pick. Settings › Models edits it (desktop and web); the iPhone app shows it under Account › Models.

## What is stored

`member_rosters` in D1 (migration `0069_member_rosters.sql`), one row per member: the roster as JSON (`Roster` in
[shared roster](../packages/shared/src/roster.ts)).

| Field | Meaning |
|---|---|
| `models[]` | `{id, runtime, model, name, strengths, roles, efforts}`, in order of preference. `runtime` is `claude`, `codex` or `antigravity` |
| `roles` | the kinds of task the model takes: `orchestrator`, `code`, `architecture`, `ui`, `creative`, `review`, `research`, `computer`, `specs` |
| `efforts` | the efforts to use, the first one by default |
| `rules[]` | hard rules, said to the dork word for word |
| `maxEffort` | the highest effort any worker gets (`xhigh` for "no max reasoning") |
| `notes` | free markdown for the dork |
| `source` | `default`, `template` or `custom` (any edit after an import) |

A member with no row gets `defaultRoster(connected)`, built from what they have connected. **Available** is never stored: it is
worked out on every read from the member's subscriptions and keys (`rosterConnections` in
[roster](../apps/cloud/src/runtime/roster.ts), the same checks a start makes): Claude Code, Codex (`HOSTED_CODEX` and a Codex
login) and Antigravity (a Gemini key or an Antigravity login). Connecting or removing one changes the picks at once, with no edit.

## How a model is picked

`pickModel(roster, connected, {role?, model?, effort?, message?})`:

1. The role is the one asked for, else inferred from the task's words (`inferRole`), else `code`.
2. A requested model is used when it is available and the roster lets it take that role.
3. Otherwise the first available model listed for the role, else the first available model at all. The pick carries a note saying
   why ("Sol 6.2 is not available (Codex is not connected), so Opus 5.5").
4. Effort: the one asked for if the model allows it, else the model's first, capped at `maxEffort`.

Nothing available, no member, or a local worker: the old defaults stand (`DEFAULT_CLAUDE_MODEL`, the caller's model).

## Where it is used

| Place | What the roster decides |
|---|---|
| `POST /dorks` with no agent or model (New dork, automations) | `withRosterPick` in [engine](../apps/cloud/src/runtime/engine.ts): a dork runs on the orchestration pick, a worker on the task's pick |
| `dork_create` (box bridge and the Pi brain) | `create` in [crew](../apps/cloud/src/runtime/crew.ts): model and effort for the task's role; the result names them and any fallback |
| A coordinator's configure | the roster as markdown (available models only), appended to its standing guidance (`ROSTER_GUIDANCE`) |
| The Pi brain | its own model (`brainModelId` for its provider) and the same markdown in its prompt |
| Worker cards and rows | the model and effort each worker runs on; hovering says which role picked it |

`runtime_sessions.roster_role` records the role a session was picked for.

## Templates

`ROSTER_TEMPLATES`: **Claude builds, OpenAI checks** puts Neon 4 on orchestration and specs, Opus 5.5 on code, architecture and
UI, Fable 5.2 on creative work, and Astra 6.2 and Sol 6.2/6.1 on review, research and computer use, with three hard rules. Import
replaces the roster; Reset goes back to the default for the member's connections.

## API

`GET /v1/orgs/:orgId/api/roster` returns `RosterView` (the roster with `available` per model, the connections, the picks per role,
the markdown and the templates). `PUT` saves a roster, `DELETE` resets it, `POST /roster/template {id}` imports one.
