# Modes: code and nerd

Every worker has a **mode** that decides what kind of worker it is: its instructions and the crew tools it is offered. One table
(`packages/shared/src/modes.ts`) declares what each mode changes; the bridge and the app read it.

**Cloud nerds are coordinators** ([crews](crew.md)). A nerd starts with no repository; the workers it starts are its children
(`parent_id`, the view's `parentId`): the app lists them inside the nerd, not in the sidebar, and each finished worker turn reaches
the nerd as a report. A cloud worker keeps the mode it started with: `POST /api/dorks/:id/mode` refuses a switch either way.

| | **Code** | **Nerd** |
|---|---|---|
| For | Work in a repository that ships as pull requests | Planning a goal and running other workers to reach it ([crews](crew.md)) |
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
| A mode is a field of the worker, not a separate product or app | One engine (box, lifecycle, transcript, artifacts) serves both; a mode only changes what the agent is told and offered |
| Connectors and skills are the same in every mode | The owner's own tools belong to the owner, not to a mode |
| No model default per mode | The owner picks the model |
| The mode is set when a worker starts (cloud) | A nerd's workers and a code worker's branch belong to what it started as |

## Nerd reach

A nerd steers, stops and archives only the workers it started. Beyond its crew it may list the owner's other workers
(`dork_list` with `all: true`, marked `[other]`), read them (`dork_get`, `dork_read`) and leave one a note (`dork_send`), delivered at
that worker's next turn boundary as information from another agent, never as the owner's instruction or consent. Its guidance tells
it to prefer the workers it started and never take over another worker's task.

## Wire

- The `Dork` view and `CrewDork` carry `mode`.
- `POST /api/dorks` takes `mode`; `POST /api/dorks/:id/mode {mode}` switches it (under the org's API on the Worker).
- `configure` carries `mode` (absent: code). The bridge answers `crew.role` with `{role, mode}`.

## App

- Where a worker starts sets its mode: the sidebar title bar's `+` (New dork) opens a dialog that asks only a name, with the face
  the dork will have (a dice re-rolls it), and starts a nerd at once: its first message asks it to introduce itself and ask what it is
  for. The face is the dork's `faceSeed`, kept with it so every avatar is the one the dialog showed (`NewDorkDialog.tsx`); a dork without one is
  drawn from its id. A Claude dork's model is set when it is created through `dork_create` or the API (a known alias or full id, or the
  request fails) and changed under Runs on in its Details; a section header's right click offers
  the same. The full coding-worker form (repository, build, model) is on the `+`'s right click (New coding worker) and on any
  link that presets a repository, build, location or mode. Plain `/dorks` with no chat open is the list's home: New dork and the
  setup checklist.
- The sidebar is a list of dorks, like a list of conversations (`AppSidebar.tsx`, `ChatList.tsx`): each row is the dork's face, which
  is also its status (the dork mark moving while it works, blue when a finished turn is unread, yellow when it waits on the owner,
  an outline while it sleeps; a nerd's emoji on its corner), its name, when it last did something and its last words (`preview`, or
  its `status_set` note). Code workers and nerds share the list; a nerd's workers stay inside it.
- Pinned dorks come first, then sections the owner names, then the rest under Dorks. A row's right click pins it or moves it to a
  section (Move to › a section, Dorks or New section…); a section header's renames or deletes it (its dorks go back under Dorks).
  Sections, placements and pins are per browser and per org in localStorage (`lib/sidebarSections.ts`), like the rows' order.
- The foot holds the org switcher, Settings and the version. Plugins and Builds are Settings pages
  (`/settings/plugins`, `/settings/builds`); their old paths redirect there. Routines live in each dork's Details ([automations](automations.md)); `/settings/automations` opens the dork.
- On mobile, a new worker with no repository chosen is a nerd.

## Dorks

A dork (a top-level nerd: it delegates the work) reads like a messages app; the work it does is never shown there
(docs/research/always-on-agents.md). A worker that does the work itself (a code worker) keeps its transcript and header,
so the work done stays in view.

- **The thread** (`ChatMessages` with `look="messages"`, `DorkTurn` in `ChatBlock.tsx`): your messages are bubbles on the right; the
  dork's are bubbles on the left. A line holding only `---` splits a reply into separate bubbles, and short paragraphs are separate
  bubbles too (code, lists, tables and headings stay one). Each image is a message of its own, a picture with no bubble. What the
  dork says is drawn the way a messages app draws texts (`threadSaid`, `apps/web/src/lib/dorkThread.ts`): a turn's last message, and
  an ack sent with its first tool call when it is short; text between tool calls is the dork at work and is not drawn (if a turn ends
  with nothing said after its last tool call, its last such text is). A message the Stop hook sent back to be cut is replaced by its
  rewrite, so only the rewrite shows. While the dork works, the message it is on is held under the typing dots until what comes next
  says what it was. A reply of exactly `(pass)` or `NOTHING NEW` draws nothing, and a reply still being written is held while it could
  spell one. The tool calls, to-do lists, notices (other than errors), ship, build and verification cards are not drawn: only
  what the dork said, what it asks of the owner (a question, a login, a vault use, a merge, a machine change, the owner's computer), and
  a card for each worker it handed work to. A dork card (`card_show`, `DorkCard.tsx`) is the dork's offer or choice: a title, a sentence
  or two and up to three buttons; it is drawn from the tool call, a tap sends the button's reply as your message, and the card marks
  that action and closes once you write. A day and time line sits above the first message and after a quiet half hour.
- **A slim top bar** (`DorkHeader.tsx`, 48px): the dork's face and name in a solid, hairline-bordered pill (no shadow, no status line) centred over
  the thread, the name truncating. It floats: the messages scroll under it, and under the composer, with no fill band behind either
  (`FloatingComposer.tsx` pads the thread by the composer's height, `--composer-h`). It is there with its details open or closed,
  and it moves the window. The button that brings the details back is at its right end while they are closed. A worker keeps its
  page header with the crumb back to its dork, and it opens as a card stacked on the dork's card (`StackedCard`, `chat-details/layout.tsx`): the same height, inset 14px on the left so a strip of the dork's card shows and goes back to it, sliding in from the right (not under reduced motion). Card n of a deeper stack is inset n steps.
- **Typing**: while the dork works, three dots in a bubble at the end of the thread; nothing while it waits.
- **The composer** is one row: attach, the text, send (Stop while it works). No agent, model or repository controls: the dork
  chooses (`Composer`'s `bare`).
- **Workers are its coding chats.** A worker's report is a card in the thread (its name, Working, Done, Needs you or Failed, and the
  start of its report). The card opens that worker in the dork's details as a tab of its own, with its full coding transcript and
  composer, the same chat a code worker has (`CrewDetails.tsx`, `requestWorker`). A worker opened on its own page keeps its transcript.
- **Details**, the narrow panel beside the thread (420px by default, remembered apart from Chat details' split), on the sidebar's
  grey with its contents as white cards: its tabs are the top row, with the panel's hide button at the right end:
  Details first (its workers, its routines, its model with the provider's logo and its usage, as cards whose rows all share one height;
  `DorkProfile.tsx`), Artifacts, each PR a worker opens and each worker the owner opens, on the same grey with their messages and composer as white cards.
  The thread is the page's card on its own and the panel sits beside it on the window's grey, with no divider; a worker opened there runs
  close to the panel's edges (12px, its composer 10px).
- **A coding worker's composer** is one row too (attach, the text, send), with where it runs, the model and usage in a bar under it,
  the same bar as the new worker form (`ChatComposer.tsx`).
- **Who it is** is its own name (the dork's title, sent in configure as `name`) and "a dork you text", from `dorkIdentity` in `packages/shared/src/dorkVoice.ts`. Every runtime (Claude Code, Codex, OpenCode, the Pi brains) gets it, and it overrides the CLI's "You are Claude Code". Asked to introduce itself it says so in one short sentence.
- **The voice** is the coordinator guidance (`infra/bridge/src/guidance.ts`) and `DORK_TEXTING`, after hark.com: one message of 3 to 6 short
  lines (at most about 60 words; a second split by `---` only when needed, three at most), the result first with its specifics, at most
  one concrete offer for the next action and never a generic closer, no narration, `(pass)` for progress and for status the owner already has, `(pass)` when nothing needs saying, ask with one-click choices after preparing the work, and
  no promised follow-up without something that will wake it.

One rule decides which screen a thread gets, everywhere (its page, a narrow window, the phone, a dork's panel): `screenKind` in
`apps/web/src/lib/screenKind.ts`. A top-level nerd is a **dork**: the pill header, bubbles, its face on the ball in the rail, typing
dots, "Message <name>" and its crew as the details. Anything else is a **worker** (one a dork started, or a coding session of its own):
the title row with the crumb to its dork, the coding transcript with its index ticks and status line, its PR, diff and checks as the
details, its face alone (`fill="none"`, in the sidebar too) and a composer that steers. Neither screen borrows the other's chrome.
