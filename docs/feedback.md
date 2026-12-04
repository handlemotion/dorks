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

The [shared tool schema](../packages/shared/src/feedback.ts) defines the report. Feedback goes to a public issue. Its authoring context can name the provider, model and mode, while the repository the session works in may be private.

## Rules the Worker enforces

The [Worker](../apps/cloud/src/runtime/feedback.ts) scrubs and rate-limits reports. When exercising the filing path, set `DORKS_FEEDBACK_REPO` to a scratch repository.
