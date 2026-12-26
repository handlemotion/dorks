# A dork sets itself up

A dork changes its own setup when the owner asks in chat, so the common settings need no settings page. It uses the `self_*` tools of
its dorks MCP server (`infra/bridge/src/mcp.ts`), listed for a coordinator (a dork you text) only. The server side is
`apps/cloud/src/runtime/selfConfig.ts`, reached through the bridge op `self`.

| Tool | What it changes | Asks first |
|---|---|---|
| `self_get` | nothing: its name, face, model and effort with the choices, standing instructions, the team's skills and MCP servers, what is always allowed, its latest changes | no |
| `self_update` | its name, its face (colour, glasses, resting mood, or just a new one), its standing instructions | no |
| `self_update` | its model or effort | yes: it can change what the dork costs |
| `self_skill` | installs or removes one of the team's skills | yes: every dork of the team gets them |
| `self_connection` | adds or removes one of the team's MCP servers | yes: they can hold keys, and every dork gets their tools |

Machine setup stays with the `machine_*` tools, which already submit a draft for the owner's approval ([builds](builds.md)). Routines
belong to [automations](automations.md).

## The approval card

A change that asks first shows an approval card in the thread: what the dork wants, its reason, then **Deny**, **Always Allow** and
**Allow Once**. The owner's answer reaches the dork as its next turn (a `notify` command, as an answer to a merge request does), and the card gives way to that event's bubble in the thread.
**Always Allow** keeps a rule for that dork and that kind of change (`runtime_self_rules`): later changes of the kind apply without a
card and say so. A newer ask of the same kind replaces a card still waiting. Any member can answer a model change; the team's skills
and MCP servers need an owner or admin, as in Customize. The web answers through
`POST /v1/orgs/:org/api/dorks/:id/approvals/:requestId` with `{decision: "once" | "always" | "deny"}`.

## What it keeps

- **Name**: the dork's title. It reaches the agent's identity at its next start.
- **Face and colour**: a new face seed (`seedWithFace` in `packages/shared/src/approvals.ts`) whose drawn face has the traits asked
  for. Nothing else is stored.
- **Standing instructions**: `runtime_sessions.instructions`, sent in configure and appended last to the dork's guidance. A change
  restarts the agent after its turn.
- **Changes**: every change, applied or asked, is a row of `runtime_self_changes`. The dork's Details lists the latest under
  **Setup**, with the standing instructions. A connection's header and variable values are sealed until applied, then dropped.
