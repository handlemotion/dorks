# Modes: dorks and workers

The app says two words. A **dork** is a bot you message, in the spirit of Devin: give it a large piece of development and it plans
it, runs workers to build it and reports back; it also answers, looks things up, researches and makes artifacts itself. A **worker**
is a coding session that ends in a pull request. The desktop app is the ADE around them ("App" below): the dorks are the balls at the
top of the sidebar, and the workers they run are listed under them by build. Every session has a **mode**
that decides which one it is: its instructions and the crew tools it is offered. One table (`packages/shared/src/modes.ts`)
declares what each mode changes; the bridge and the app read it. The identifiers keep their old names (`mode: "nerd"` is a dork,
`mode: "code"` a worker); only the words people read changed ([product model](research/dork-product-model-2026.md)).

**Dorks are coordinators** ([crews](crew.md)). A dork starts with no repository; the workers it starts are its children
(`parent_id`, the view's `parentId`): the app lists them inside the dork, not in the sidebar, and each finished worker turn reaches
the dork as a report. A cloud session keeps the mode it started with: `POST /api/dorks/:id/mode` refuses a switch either way.

| | **Worker** (`code`) | **Dork** (`nerd`) |
|---|---|---|
| For | Work in a repository that ships as pull requests | Answering, research and running workers for the coding ([crews](crew.md)) |
| Repository | Optional (`owner/name`); one without is listed under Other | None |
| Instructions (Claude) | Claude Code's prompt plus the final-answer and skills guidance | A worker's, plus the coordinator guidance |
| Autonomy hooks and `dorks` MCP tools | All, plus the thread tools on a runtime that offers them ([crews](crew.md), "Threads") | All, plus the coordinator's crew tools |
| Standing jobs (`job_*` tools, [automations](automations.md#standing-jobs)) | Its own: schedules and events that wake it | Its own: schedules and events that wake it |
| Shell, files, web, desktop, local access (`local_run`, `local_read`) | Yes | Yes |
| The owner's MCP servers and skills | Yes | Yes |
| Model | The owner's choice, as in every mode | |

A value other than `code` or `nerd` (an older `chat`) reads as a worker (`dorkModeOf`).

## Primary dork

Each member has one **primary dork** per workspace: home opens its thread, and it is the one that messages first and coordinates
the others. Further dorks are optional specialists, one per job, at most `MAX_SPECIALIST_DORKS` (10) beside the primary.

- **Stored** in `member_primary_dorks` (org, member, dork; migration 0062), read by `apps/cloud/src/runtime/primaryDork.ts`. The
  member's first dork becomes it when it is created (first run). If the primary is archived or deleted, the oldest live dork the
  member started takes over and is stored.
- **Wire:** the `Dork` view carries `primary: true` on the reader's primary (in `GET /api/dorks` and `GET /api/dorks/:id`).
  `POST /api/dorks/:id/primary` makes a live dork the caller started their primary. `POST /api/dorks` refuses a dork past the cap
  (409). `primaryDork(dorks)` in `@dorks/shared` picks it from a list: the marked one, else the oldest live dork (older servers
  mark none).
- **Workers are never primary**, and a teammate's dork is never yours.

## Choices

| Choice | Why |
|---|---|
| A mode is a field of the worker, not a separate product or app | One engine (box, lifecycle, transcript, artifacts) serves both; a mode only changes what the agent is told and offered |
| Connectors and skills are the same in every mode | The owner's own tools belong to the owner, not to a mode |
| No model default per mode | The owner picks the model |
| The mode is set when a session starts (cloud) | A dork's workers and a worker's branch belong to what it started as |

## Dork reach

A dork steers, stops and archives only the workers it started. Beyond its crew it may list the owner's other workers
(`dork_list` with `all: true`, marked `[other]`), read them (`dork_get`, `dork_read`) and leave one a note (`dork_send`), delivered at
that worker's next turn boundary as information from another agent, never as the owner's instruction or consent. Its guidance tells
it to prefer the workers it started and never take over another worker's task.

## Wire

- The `Dork` view and `CrewDork` carry `mode`.
- `POST /api/dorks` takes `mode`; `POST /api/dorks/:id/mode {mode}` switches it (under the org's API on the Worker).
- `configure` carries `mode` (absent: code). The bridge answers `crew.role` with `{role, mode}`.

## App

The desktop app is an ADE (agentic development environment): the sidebar is organised around the work, coding workers grouped the way
the ADE always grouped sessions, with the dorks as the coordinators on top. Dorks are bots you message, in the spirit of Devin: each
one orchestrates large pieces of development by running workers. The phone app stays chat-first (one dork per page).

- **Dork balls** (`DorkBalls.tsx`): the row under the sidebar's title bar, where the Nerds strip held the coordinators before. It
  is the sidebar's tab control: **No dork** first (a dashed ball with a person), then each dork's ball with its face (which is also its
  status), then a dashed `+` that starts a new dork. One is always picked and it decides what the sidebar lists; the picked ball wears
  the selected row's raised fill, like the open chat's row, and the sidebar's one hover fill springs onto the balls as onto rows. Arrow
  keys move between them. A ball has the dork's right-click menu (Make primary, Pin, Move to, then the chat's actions); the primary
  and pinned dorks come first, then each of the owner's sections, then the rest, with a hairline between groups. A dot marks a ball
  whose dork or workers wait on the owner.
- **Scope** (`lib/sidebarScope.ts`): the picked ball, per browser and per org. Picking a dork opens its thread; picking No dork opens
  the new worker form. Opening any chat moves the balls to its scope (a dork, its worker's dork, or No dork for a worker the owner
  started), so what is open is always listed. **Home** (`/dorks` with no chat open, `DorksHome`) opens the scope's place: the dork's
  thread (the primary's until a ball is picked) or, once No dork was picked, the new worker form. With no dork yet it is first run
  ([onboarding](onboarding.md)).
- **Pages**, under the balls: **Workers** (`/sessions`, every worker, with the count waiting on the owner), **Builds**
  (`/settings/builds`, with the machine changes to review) and **Plugins** (`/settings/plugins`).
- **The scope's chats**: a dork's own thread row (its face, name, when it last did something and its last words), or No dork's **New
  session** (the full worker form: repository, build, model; `/dorks?mode=code`, a worker with no dork). Then the scope's workers,
  each a chat row with its face alone (`fill="none"`) that opens the worker full width in the main area.
- **Build groups** (`BuildGroups` in `AppSidebar.tsx`): the scope's workers grouped by the build they run on, then the rest by
  repository and place (a repository's cloud group before its local one, Other last; once any worker runs locally every group says
  where). Each group folds shut (remembered) and keeps its own row order. In No dork every build shows, an empty one with New session
  (or Set up build while it has no image), and a group header's `+` starts a worker there; a dork's scope shows only the groups its
  workers are in. A header's right click holds its New session, All workers, Archived workers and **Customize sidebar**
  (`SessionGroupsDialog.tsx`), which picks the builds and repositories that show (per browser and per org).
- **New dork** is the title bar's `+` (and the balls' dashed `+`, File › New Dork on the Mac): a dialog that asks only a name, with
  the face the dork will have (a dice re-rolls it), and starts a dork at once: its first message asks it to introduce itself and ask
  what it is for. The face is the dork's `faceSeed` (`NewDorkDialog.tsx`); a dork without one is drawn from its id. A Claude dork's
  model is set when it is created through `dork_create` or the API and changed under Runs on in its Details.
- **Workers** (`/sessions`, `SessionsPage.tsx`) lists every worker by status (Needs you, In progress, In review, Failed, Done,
  Archived), each row with its repository and the dork that started it, with the owner filter and **New coding worker**.
- The foot holds the org switcher, Settings and the version. Routines live in each dork's Details ([automations](automations.md));
  `/settings/automations` opens the dork. Old `/builds` and `/plugins` links redirect to their Settings pages.
- On mobile, a new session with no repository chosen is a dork.

## Dorks

A dork (a top-level session in `nerd` mode: it delegates the coding) reads like a messages app; the work it does is never shown there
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
  page header with the crumb back to its dork, and opens full width in the main area like any chat, its row selected in the sidebar
  under its dork's ball.
- **Typing**: while the dork works, three dots in a bubble at the end of the thread; nothing while it waits.
- **The composer** is one row: attach, the text, send (Stop while it works). No agent, model or repository controls: the dork
  chooses (`Composer`'s `bare`).
- **Workers are its coding chats.** A worker's report is a card in the thread (its name, Working, Done, Needs you or Failed, and the
  start of its report). On desktop the card, like the worker's row in Details › Workers, opens the worker as a full chat in the main
  area, with its full coding transcript and composer; on the phone, which has no sidebar, it opens in the dork's details as a tab
  (`CrewDetails.tsx`, `requestWorker`).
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
  lines (at most about 60 words; a second split by `---` only when needed, three at most), the result first with its specifics,
  no offer for a step it could take itself and never a generic closer, no narration, `(pass)` for progress and for status the owner already has, `(pass)` when nothing needs saying, and
  no promised follow-up without something that will wake it.
- **When it acts and when it asks** is `DORK_ACT` (`packages/shared/src/dorkVoice.ts`), in every agent's standing guidance and the Pi brain's prompt: an obvious, low-risk, reversible next step (a bug it found or filed, a failing test, a flaky check, a worker on an obvious fix, a retry) it takes and reports; it asks only for the user's call (money, something destructive or irreversible, an outward-facing act not authorized, access to their devices or accounts through the tool that asks them, a genuinely open product choice), after preparing the work, with one-click choices. A preference on a minor choice it goes with and says so. The Stop check `askReason` sends back, once, a final message that ends on a yes-or-no ask for a step it could take itself ("Should I put a worker on #873?", "Is the 30-minute delay OK?"); a question about money, deletion, merging, sending or a choice between options stands.

One rule decides which screen a thread gets, everywhere (its page, a narrow window, the phone, a dork's panel): `screenKind` in
`apps/web/src/lib/screenKind.ts`. A top-level session in `nerd` mode is a **dork**: the pill header, bubbles, its face on the ball in the rail, typing
dots, "Message <name>" and its crew as the details. Anything else is a **worker** (one a dork started, or a coding session of its own):
the title row with the crumb to its dork, the coding transcript with its index ticks and status line, its PR, diff and checks as the
details, its face alone (`fill="none"`, in the sidebar too) and a composer that steers. Neither screen borrows the other's chrome.
