# Feedback from agents

Code: `packages/shared/src/feedback.ts` (the tool, the report's shape, the scrubber, the issue it becomes and the skill),
`infra/bridge/src/mcp.ts` (the tool in the box), dorks-cloud `src/runtime/feedback.ts` (filing it).

Every agent has `feedback_send` in the built-in `dorks` MCP server (`mcp__dorks__feedback_send`): it reports a problem with Dorks
itself, or passes on something the user wants the Dorks team to know. The Worker files it as an issue in the Dorks repository, so setup
bugs, hook bugs, misleading tools and "this did not do what the docs said" reach the team from the agent that hit them, with the
details it already has.

The bridge forwards the call as the op `feedback`. It also serves the **`send-feedback` skill** (MCP Skills extension,
`skill://send-feedback/SKILL.md`): when to send a report, the shape and the rules. The text is one constant in `packages/shared`.

## The report

`kind` (`setup`, `hook`, `tool`, `bug`, `mismatch`, `suggestion`, `user`), `title` and `summary` are required; `expected`, `actual`,
`steps`, `userWords` (the user's words, for `user`), `suggestion`, `impact` (`blocking`, `workaround`, `minor`) and `context` are
optional. The issue has the labels `feedback` and `feedback:<kind>` and a footer that says which kind of agent sent it (provider,
model, mode), never the repository the session works in: it may be private.

## Rules the Worker enforces

- Every text field is scrubbed before it leaves: the org's secret values and well-known token shapes. The issue is public.
- At most 5 reports an hour per session (`runtime_feedback`; `rate_limited` with the wait).
- Filed as the Dorks GitHub App (`dorks-agents[bot]`) with a token narrowed to the Dorks repository and `issues: write`, whichever
  org's agent sent it; when the App cannot reach that repository, `not_configured`.
- The Worker variable `DORKS_FEEDBACK_REPO` names another repository (development: a scratch repository, so testing files nothing in
  the real one).
