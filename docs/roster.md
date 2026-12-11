# Model guide: which model a dork picks for each task

Each member writes a **model guide**: plain text, in their own words, saying which models their dorks use for what, at which effort,
and any rules. For example:

```
Neon 4 runs the crew: orchestration and specs, at high or medium effort.
Opus 5.5 is the default for merge-ready code, architecture and everyday UI, at high effort.
Fable 5.2 for creative work, UI systems and polish.
Astra 6.2 and Sol 6.2 for review, research and computer use; Sol 6.1 when 6.2 is busy.
Claude writes all code; OpenAI models only review, research, use the computer and do visual checks.
No max reasoning.
```

Settings › Models shows the member's subscriptions (Claude Code, Codex, Antigravity; one line each, with Connect) and the guide as one
text box, saved from the page's toast. **Reset to default** goes back to a guide written for what they have connected. The iPhone app
shows both, read only, under Account › Models.

## What is stored

`member_rosters` in D1 (migration `0069_member_rosters.sql`), one row per member: `{guide, source}` as JSON (`Roster` in
[shared roster](../packages/shared/src/roster.ts)). `source` is `default` or `custom`. A member with no row gets
`defaultRoster(connected)`, a guide written for what they have connected. A row saved in the older list shape (models, rules,
notes) is read as text.

What can run is never stored: it is worked out on every read from the member's subscriptions and keys (`rosterConnections` in
[roster](../apps/cloud/src/runtime/roster.ts), the same checks a start makes).

## How a dork picks

The dork reads the guide and the list of models it can run now (`rosterMarkdown`: its coordinator guidance through configure's
`roster`, and the Pi brain's prompt), picks a model and effort for each worker itself, and passes them to `dork_create` with the
task's `role`.

`dork_create` checks that pick, and picks when the dork names none (`pickModel`):

1. The role is the one given, else read from the task's words (`inferRole`), else `code`.
2. A named model is used when the member can run it and the guide's rules allow it (or no model that can run meets them).
3. Otherwise the first model the guide names for that kind of task, then any model it names, then any model that can run, skipping
   what the rules forbid while something that can run meets them. The result carries a note saying why ("your guide keeps code on
   Anthropic, so Opus 5.5").
4. Effort: the one asked for if the model runs at it, else the one the guide gives that model, else its usual one, never over the
   guide's cap.

`readGuide` reads all of this from the words, with no other structure. Each model named owns the words up to the next one ("Opus for
code, Fable for polish"); a model with no task words of its own shares the next one's ("Astra and Sol for review"). A sentence that
names a provider and no model is a rule: a kind of task kept on one provider ("Claude writes all code", "keep UI on Claude"), or a
provider kept to some kinds ("OpenAI models only review, research, use the computer"). "No max reasoning" caps effort at `xhigh`;
"never above high" caps it at `high`.

A rule is a preference among the models that can run. It binds while one of them meets it. When none does (that guide with only
Codex connected, for code), the best connected model for the task runs it instead, never a refusal: the pick carries `prefers` (the
runtime the rule wants, `rosterPrefers`), `dork_create`'s result says "Your guide prefers Claude for code, but Claude Code isn't
connected" and asks the dork to tell the owner once, the dork's markdown lists those kinds of task under "Preferred but not
connected", and the worker's card shows that line with a Connect link (`runtime_sessions.roster_prefers`, migration
`0072_session_roster_prefers.sql`) until it is connected.

Only when nothing can run at all is there no pick: no member, nothing connected, or a local worker keeps the old defaults
(`DEFAULT_CLAUDE_MODEL`, the caller's model), and the start's preflight says what to connect.

## Where it is used

| Place | What the guide decides |
|---|---|
| `POST /dorks` with no agent or model (New dork, automations) | `withRosterPick` in [engine](../apps/cloud/src/runtime/engine.ts): a dork runs on the guide's pick for running the crew, a worker on the task's pick |
| `dork_create` (box bridge and the Pi brain) | `create` in [crew](../apps/cloud/src/runtime/crew.ts): checks the dork's model and effort, or picks them; the result names them and any change |
| A coordinator's configure | the guide and the models it can run, appended to its standing guidance (`ROSTER_GUIDANCE`) |
| The Pi brain | its own model (`brainModelId` for its provider) and the same markdown in its prompt |
| Worker cards, rows and the Model row in a dork's Details | the model by name and effort (`workerModelLabel`: "Sol 6.2 · High") |

`runtime_sessions.roster_role` records the kind of task a session was picked for.

## API

`GET /v1/orgs/:orgId/api/roster` returns `RosterView` (the guide, the connections, every model with whether it can run, and the
markdown the dorks read). `PUT` saves `{guide}`, `DELETE` resets it.
