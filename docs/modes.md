# Modes: code and nerd

Every session has a **mode** that decides what kind of session it is: its instructions and the crew tools it is offered. One table
(`packages/shared/src/modes.ts`) declares what each mode changes; the bridge and the app read it.

**Cloud nerds run as threads.** Crews are not in cloud sessions yet ([crews](crew.md)): the Worker keeps a session asked for as
`nerd` a nerd, so the app lists it with the nerds, but it runs as a thread without a repository. The threads it starts are its children
(`parent_id`, the view's `parentId`): the app lists them inside the nerd, not in the sidebar. The Worker refuses a switch to `nerd`
on a live session (dorks-cloud `src/runtime/api.ts`).

| | **Code** | **Nerd** |
|---|---|---|
| For | Work in a repository that ships as pull requests | Planning a goal and running other sessions to reach it ([crews](crew.md)) |
| Repository | Optional (`owner/name`); one without is listed under Other | None |
| Instructions (Claude) | Claude Code's prompt plus the final-answer and skills guidance | Code's, plus the coordinator guidance |
| Autonomy hooks and `dorks` MCP tools | All, plus the thread tools on a runtime that offers them ([crews](crew.md), "Threads") | All, plus the coordinator's crew tools |
| Shell, files, web, desktop, local access (`local_run`, `local_read`) | Yes | Yes |
| The owner's MCP servers and skills | Yes | Yes |
| Model | The owner's choice, as in every mode | |

A value other than `code` or `nerd` (an older `chat`) reads as code (`dorkModeOf`).

## Choices

| Choice | Why |
|---|---|
| A mode is a field of the session, not a separate product or app | One engine (box, lifecycle, transcript, artifacts) serves both; a mode only changes what the agent is told and offered |
| Connectors and skills are the same in every mode | The owner's own tools belong to the owner, not to a mode |
| No model default per mode | The owner picks the model |
| The mode can be switched on a live session | The bridge restarts the agent on the same session with the new flags once the turn ends, as for a model change |

## Nerd reach

A nerd steers, stops and archives only the workers it started. Beyond its crew it may list the owner's other sessions
(`dork_list` with `all: true`, marked `[other]`), read them (`dork_get`, `dork_read`) and leave one a note (`dork_send`), delivered at
that session's next turn boundary as information from another agent, never as the owner's instruction or consent. Its guidance tells
it to prefer the sessions it started and never take over another session's task.

## Wire

- The `Dork` view and `CrewDork` carry `mode`.
- `POST /api/dorks` takes `mode`; `POST /api/dorks/:id/mode {mode}` switches it (under the org's API on the Worker).
- `configure` carries `mode` (absent: code). The bridge answers `crew.role` with `{role, mode}`.

## App

- Where a session starts sets its mode: New session starts a code session; the Nerds group's `+` starts a nerd, with no repository
  chooser. An open session's bar names its build (or the base machine), not its repository.
- The sidebar lists the nerds in a group of their own, then the code sessions by repository (`AppSidebar.tsx`).
- On mobile, a new session with no repository chosen is a nerd.
