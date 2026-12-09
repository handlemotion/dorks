# Modes: code and nerd

Every session has a **mode** that decides what kind of session it is: its instructions and the crew tools it is offered. One table
(`packages/shared/src/modes.ts`) declares what each mode changes; the bridge and the app read it.

**Cloud nerds are coordinators** ([crews](crew.md)). A nerd starts with no repository; the workers it starts are its children
(`parent_id`, the view's `parentId`): the app lists them inside the nerd, not in the sidebar, and each finished worker turn reaches
the nerd as a report. A cloud session keeps the mode it started with: `POST /api/dorks/:id/mode` refuses a switch either way.

| | **Code** | **Nerd** |
|---|---|---|
| For | Work in a repository that ships as pull requests | Planning a goal and running other sessions to reach it ([crews](crew.md)) |
| Repository | Optional (`owner/name`); one without is listed under Other | None |
| Instructions (Claude) | Claude Code's prompt plus the final-answer and skills guidance | Code's, plus the coordinator guidance |
| Autonomy hooks and `dorks` MCP tools | All, plus the thread tools on a runtime that offers them ([crews](crew.md), "Threads") | All, plus the coordinator's crew tools |
| Standing jobs (`job_*` tools, [automations](automations.md#standing-jobs)) | Its own: schedules and events that wake it | Its own: schedules and events that wake it |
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
| The mode is set when a session starts (cloud) | A nerd's workers and a code session's branch belong to what it started as |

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

- Where a session starts sets its mode: the sidebar title bar's `+` (New dork) starts a code session; New nerd, on the `+`'s right
  click and a section header's, starts a nerd, with no repository chooser. An open session's bar names its build (or the base
  machine), not its repository.
- The sidebar is a list of dorks, like a list of conversations (`AppSidebar.tsx`, `ChatList.tsx`): each row is the dork's face, which
  is also its status (the dork mark moving while it works, blue when a finished turn is unread, yellow when it waits on the owner,
  an outline while it sleeps; a nerd's emoji on its corner), its name, when it last did something and its last words (`preview`, or
  its `status_set` note). Code sessions and nerds share the list; a nerd's workers stay inside it.
- Pinned dorks come first, then sections the owner names, then the rest under Dorks. A row's right click pins it or moves it to a
  section (Move to › a section, Dorks or New section…); a section header's renames or deletes it (its dorks go back under Dorks).
  Sections, placements and pins are per browser and per org in localStorage (`lib/sidebarSections.ts`), like the rows' order.
- The foot holds the org switcher, Settings and the version. Plugins, Builds and Automations are Settings pages
  (`/settings/plugins`, `/settings/builds`, `/settings/automations`); their old paths redirect there.
- On mobile, a new session with no repository chosen is a nerd.
