# Feedback from agents

Status: first cut. Code: `packages/shared/src/feedback.ts` (the tool, the report's shape, the issue it becomes and the skill),
`apps/server/src/services/feedback.ts` (filing it), `apps/server/src/http/mcp.ts` (external), `infra/bridge/src/mcp.ts` (in the box).

Any agent with the dorks MCP server can report a problem with Dorks itself, or pass on something the user wants the Dorks team to know,
with one tool, `feedback_send`. The server files it as an issue in the Dorks repository, so setup bugs, hook bugs, misleading tools and
"this did not do what the docs said" reach the team from the agent that hit them, with the details it already has.

## Who has it

| Where | How | Caller (for the limit and the footer) |
|---|---|---|
| Every dork, in its sandbox | the built-in `dorks` MCP server (`mcp__dorks__feedback_send`), forwarded as the bridge op `feedback` | the dork |
| The owner's other agents (Claude Code, Claude Desktop, Cursor, a script) | `POST /mcp` with the owner token ([crews](crew.md)) | the owner |

Both serve the **`send-feedback` skill** (MCP Skills extension, `skill://send-feedback/SKILL.md`): when to send a report, the shape and
the rules. The bridge serves it from its own skills table (`infra/bridge/src/mcp-skills.ts`); `POST /mcp` serves it with the MCP
TypeScript SDK v2's skills extension (`SkillsExtension` over `memorySkillFiles`). The text is one constant in `packages/shared`.

Cloud sessions (Teams) call the dorks-cloud Worker instead of this server. Its `feedback` op (dorks-cloud `src/runtime/feedback.ts`)
uses the same schema, scrubber and issue shape from `@dorks/shared`, and files the issue as the Dorks GitHub App (`dorks-agents[bot]`)
with a token narrowed to the Dorks repository and `issues: write`, whichever org's agent sent it.

## The report

`kind` (`setup`, `hook`, `tool`, `bug`, `mismatch`, `suggestion`, `user`), `title` and `summary` are required; `expected`, `actual`,
`steps`, `userWords` (the user's words, for `user`), `suggestion`, `impact` (`blocking`, `workaround`, `minor`) and `context` are
optional. The issue has the labels `feedback` and `feedback:<kind>` (GitHub drops labels the token may not set) and a footer that
says which kind of agent sent it (provider, model, mode), never the repository the dork works in: it may be private.

## Rules the server enforces

- Every text field is scrubbed before it leaves: the dork's box secret values, its bridge secret, the Boat key and well-known token
  shapes (the scrubber of [debugging](debugging.md)).
- At most 5 reports an hour per dork, and 5 for all of the owner's external agents together (`rate_limited` with `retryAfterMs`).
- Filed with the owner's GitHub login (`GH_TOKEN`, else the GitHub CLI's); without one, `not_configured`.
- `DORKS_FEEDBACK_REPO` names another repository (development: a scratch repository, so testing files nothing in the real one).
