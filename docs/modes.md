# Modes: dorks and workers

The app says two words. A **dork** is a bot you message, in the spirit of Devin: give it a large piece of development and it plans
it, runs workers to build it and reports back; it also answers, looks things up, researches and makes artifacts itself. A **worker**
is a coding session that ends in a pull request. The desktop app is the ADE around them ("App" below): the dorks are the balls at the
top of the sidebar, and the workers they run are listed under them by build. Every session has a **mode**
that decides which one it is: its instructions and the crew tools it is offered. One table (`packages/shared/src/modes.ts`)
declares what each mode changes; the bridge and the app read it. The identifiers keep their old names (`mode: "nerd"` is a dork,
`mode: "code"` a worker); only the words people read changed ([product model](research/dork-product-model-2026.md)).

**Dorks are coordinators** ([crews](crew.md)). A dork starts with no repository; the workers it starts are its children
(`parent_id`, the view's `parentId`): the sidebar lists them when their dork's ball is picked, and each finished worker turn reaches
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

## Base dork

Every member has at least one dork in each workspace; there is no profile without one. A member with no live dork (a new account,
or one from before this rule) gets a **base dork** the first time their app lists dorks (`GET /api/dorks`), or when they start a
worker: `ensureBaseDork` in `apps/cloud/src/runtime/baseDork.ts`. It is named after a bird no dork in the org wears yet
(`BASE_DORK_NAMES` in `@dorks/shared`: Wren, Finch, Robin, Pip, Lark, Kestrel, Heron, Sparrow, Swift, Plover, Ibis, Tern; never
Dove), has a random face, and becomes the primary. It waits asleep with no box, so nothing boots until the owner first messages it.
The app draws it, like every dork, in its own colour and awake; only its Details header shows the grey asleep face.
The insert is conditional, so two racing calls make one dork.

- **Workers always have a dork.** `POST /api/dorks` starts a worker named with no `parentId` in the caller's primary. Workers from
  before (the old personal profile) moved under their starter's primary in migration 0078; a member with no dork then has theirs
  moved when their base dork is made. Deleting a dork moves its workers to the owner's primary. An automation's session with no
  dork shows under the primary in the sidebar.
- **The last dork stays.** `POST /api/dorks/:id/archive` and `DELETE /api/dorks/:id` refuse a member's last live dork (409
  `last_dork`, "You need at least one dork, so your last one stays."); the app's Mark done and Delete show that line only when the
  server refuses, never from a local count. Removing the primary makes the owner's oldest other live dork primary at once
  (`promotePrimaryAfterRemoval` in `primaryDork.ts`).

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
the ADE always grouped sessions, with the dorks as the coordinators, switched like a browser's profiles at the sidebar's foot. Dorks are bots you message, in the spirit of Devin: each
one orchestrates large pieces of development by running workers. The phone app stays chat-first (one dork per page).

- **The sidebar** (`AppSidebar.tsx`) is the one the app had before it became a list of dorks (desktop-v0.41.0): the picked dork's row,
  **New session**, the pages, then the sessions in build groups, with the profile bar at the foot. Rows are
  30px and 2px apart under one springing hover fill; the open page's or chat's row wears the raised selection fill.
- **Pages**, under New session: **Builds** (`/builds`, with the count of machine changes to review) and **Plugins** (`/plugins`). Routines
  live in each dork's Details ([automations](automations.md)); `/settings/automations` opens the dork, and old `/settings/builds` and
  `/settings/plugins` links redirect to the pages.
- **The picked dork's row**, first in the nav: its face in a ball and its name, opening its chat (selected while it is open). A dork
  is always picked: the URL's, else the one picked last, else the primary (a saved pick that is no dork, like the old personal
  profile, falls back to it). Above New session rather than under it, so the row names the workspace
  the rest of the sidebar belongs to and New session reads as "in this dork".
- **The profile bar** (`ProfileBar.tsx`, the sidebar's foot, like a browser's profiles): at the left the owner's picture and a chevron,
  opening the account menu (organizations, Dorks Cloud sign in, Settings); in the middle the profiles; at the right a ? that opens the
  help menu (What's new, Settings, Usage, Docs, Report a problem and the version). The profiles are one per dork (there is no
  personal one; see Base dork), the primary first, then the order the owner dragged the old balls into. Each is a 24px ball with a
  16px icon (the dork's face, which is also its status); the picked one sits on the sidebar's selection fill, and a dork
  that needs the owner or failed wears a small amber or red badge. Hovering one names it with its face and shortcut, clicking it picks the profile,
  right-clicking a dork opens the chat's menu. ←/→ move along the bar, ⌃1–⌃9 (Alt elsewhere) pick a profile from anywhere. A `+`
  after them opens New dork; past seven profiles the rest sit in a `…` menu (marked amber or red when one of them needs a look), with
  New dork at its end, and the picked one always keeps a place in the bar. Dorks are workspaces: picking one shows its workers above,
  and New session or a group's `+` starts a worker in it.
- **Build groups** (`SessionsSection` in `AppSidebar.tsx`): the picked dork's workers (under the primary, also any session with no
  dork). Each is a compact row (the worker's face, the title, the PRs at the right edge) that opens
  the session full width in the main area. They are grouped by the build they run on, then the rest by repository and place (a
  repository's cloud group before its local one, Other last; once any session runs locally every group says where). Each group folds
  shut (remembered) and keeps its own row order. Every build shows, an empty one with New session (or Set up build while it has no
  image), and a group header's `+` starts a session there (a worker in the picked dork). A header's right click holds its New session,
  All sessions, Archived sessions and **Customize sidebar** (`SessionGroupsDialog.tsx`), which picks the builds and repositories that
  show (per browser and per org).
- **Done**, under a dork only, the last group, shut until opened: the dork's resolved workers (not working, not failed, not waiting,
  every PR merged or closed) and its archived ones, across every build, newest first, with their count in the header. Active ones
  stay in their build groups.
- **New session** (`/dorks` with no chat open) is a page written like a Linear issue (`NewSessionForm.tsx`): a ball at the column's
  left edge (the dork's face it starts in, else the owner's avatar), then the session's properties as pills: **Dork** (which dork;
  picking one reopens the page in it), where it runs, its build and repository, the model with its effort. Then one borderless,
  title-sized field for the whole task, growing as it is written, with a paperclip under it (or paste or drop images). **Start ⌘↵**
  floats at the page's top right. It starts a worker in the picked dork (`?parent=`; a bare `/dorks` gets the sidebar's pick) (`parentId` on `POST /api/dorks`, one of the owner's live
  dorks). A task longer than one line is titled by its first line.
- **New dork** (the profile bar's `+`, File › New Dork on the Mac) is a dialog that asks only a name, with the face the dork will have
  (a dice re-rolls it), and starts a dork at once: its first message asks it to introduce itself and ask what it is for. The face is
  the dork's `faceSeed` (`NewDorkDialog.tsx`); a dork without one is drawn from its id. A Claude dork's model is set when it is created
  through `dork_create` or the API and changed under Runs on in its Details.
- **All sessions** (`/sessions`, `SessionsPage.tsx`, from a group header's right click) lists every worker by status (Needs you, In
  progress, In review, Failed, Done, Archived), each row with its repository and the dork that started it.
- On mobile, a new session with no repository chosen is a dork.

## Dorks

A dork (a top-level session in `nerd` mode: it delegates the coding) reads like a messages app; the work it does is never shown there
(docs/research/always-on-agents.md). A worker that does the work itself (a code worker) keeps its transcript and header,
so the work done stays in view.

- **The thread** (`ChatMessages` with `look="messages"`, `DorkTurn` in `ChatBlock.tsx`): your messages are bubbles on the right; the
  dork's are bubbles on the left. A line holding only `---` splits a reply into separate bubbles, and short paragraphs are separate
  bubbles too (code, lists, tables and headings stay one). Each image is a message of its own, a picture with no bubble; several in a row are one row that scrolls sideways. Anything attached (a link card, a table, a code block) is its own row under the bubble it came from, never inside it; a link card written inside a sentence leaves an inline reference there. A worker, a pull request or issue and any other link named in a sentence is an inline reference (`Reference.tsx`, `@dorks/shared` `references.ts`): a small icon (the worker's face with its live state, the GitHub mark, the site's icon) and slightly dimmer words in the line, underlined only on hover and focus; your own bubbles and a worker's messages draw them the same. What the
  dork says is drawn the way a messages app draws texts (`threadSaid`, `apps/web/src/lib/dorkThread.ts`): a turn's last message, and
  an ack sent with its first tool call when it is short; text between tool calls is the dork at work and is not drawn (if a turn ends
  with nothing said after its last tool call, its last such text is). A message the Stop hook sent back to be cut is replaced by its
  rewrite, so only the rewrite shows. While the dork works, the message it is on is held under the typing dots until what comes next
  says what it was. A reply of exactly `(pass)` or `NOTHING NEW` draws nothing, and a reply still being written is held while it could
  spell one. The tool calls, to-do lists, notices (other than errors), ship, build and verification cards are not drawn: only
  what the dork said, what it asks of the owner (a question, a login, a vault use, a merge, a machine change, the owner's computer), and
  each worker's report as one folded line: a worker is not a card, the dork names it in its sentence (`worker_share`). A dork card (`card_show`, `DorkCard.tsx`) is the dork's offer or choice: a title, a sentence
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
- **Workers are its coding chats.** A worker's report is one quiet folded line in the thread, "Report from <worker>" beside its face, as its
  note is ("Note from <worker>"): it opens to the report's text, and is amber while the worker waits on you. It is never a card. Reports
  and notes that follow one another with no message between them are one line ("5 reports from <worker> and <worker>", their faces
  stacked, "1 needs you" while one waits): it opens to each report, grouped by worker, and a report that arrives while it is folded
  only raises the count (`lib/reportRuns.ts`). The dork names the worker in its own
  message as an inline reference with the worker's face (working, asleep, needs you, failed) and title. Hovering it says what the
  worker asks of you or is doing, its pull request and its model. On desktop the reference, like the worker's row in the sidebar (which
  also shows what it asks), opens the worker as a full chat in the main area, with its full coding transcript and composer; on the
  phone, which has no sidebar, the reference asks for it through `requestWorker` (`CrewDetails.tsx`).
- **Details**, the one narrow panel beside the thread (420px by default, remembered apart from Chat details' split), in the same page
  card as the thread behind Chat details' hairline: no tabs, no `+` and no bar, only the hide button floating at the top right. First
  the dork's ball centred with its name under it in regular weight, each changed in place (the name turns into a field; the ball opens
  a small picker under it with New dork's dice, Cancel and Use; `PATCH /api/dorks/:id` with `title` or `faceSeed`). Then cards of
  48px settings rows, label left and value right in secondary text (`DorkProfile.tsx`): Runs on (the model, a picker with a small
  chevron that offers every connected provider's model; usage as a percentage with a thin bar), Routines,
  and Setup (what it set up for itself). Its workers' pull requests are not listed: they reach the owner as ready-to-merge cards in the
  chat, and a PR opens in the chat of the worker that owns it, on that PR's tab (`requestPullRequest`); a dork's chat never opens PR
  tabs. Its workers are not listed here: the sidebar lists them. A document its brain wrote opens under its
  card in the thread.
- **A coding worker's composer** is one row too (attach, the text, send), with where it runs, the model and usage in a bar under it,
  the same bar as the new worker form (`ChatComposer.tsx`).
- **Who it is** is its own name (the dork's title, sent in configure as `name`) and "a dork you text", from `dorkIdentity` in `packages/shared/src/dorkVoice.ts`. Every runtime (Claude Code, Codex, OpenCode, the Pi brains) gets it, and it overrides the CLI's "You are Claude Code". Asked to introduce itself it says so in one short sentence.
- **The voice** is the coordinator guidance (`infra/bridge/src/guidance.ts`) and `DORK_TEXTING`: one message of one or two short
  sentences (at most 30 words; a second split by `---` only for something the owner must act on), a few words (at most 6) to acknowledge an instruction handed to a worker, one message when a goal lands instead of one per worker report, the result first with its specifics,
  no offer for a step it could take itself and never a generic closer, no narration, `(pass)` for progress and for status the owner already has, `(pass)` when nothing needs saying, and
  no promised follow-up without something that will wake it.
- **When it acts and when it asks** is `DORK_ACT` (`packages/shared/src/dorkVoice.ts`), in every agent's standing guidance and the Pi brain's prompt: an obvious, low-risk, reversible next step (a bug it found or filed, a failing test, a flaky check, a worker on an obvious fix, a retry) it takes and reports; it asks only for the user's call (money, something destructive or irreversible, an outward-facing act not authorized, access to their devices or accounts through the tool that asks them, a genuinely open product choice), after preparing the work, with one-click choices. A preference on a minor choice it goes with and says so. The Stop check `askReason` sends back, once, a final message that ends on a yes-or-no ask for a step it could take itself ("Should I put a worker on #873?", "Is the 30-minute delay OK?"); a question about money, deletion, merging, sending or a choice between options stands.

One rule decides which screen a thread gets, everywhere (its page, a narrow window, the phone, a dork's panel): `screenKind` in
`apps/web/src/lib/screenKind.ts`. A top-level session in `nerd` mode is a **dork**: the pill header, bubbles, its face on the ball in the rail, typing
dots, "Message <name>" and its crew as the details. Anything else is a **worker** (one a dork started, or a coding session of its own):
the title row with the crumb to its dork, the coding transcript with its index ticks and status line, its PR, diff and checks as the
details, its face alone (`fill="none"`, in the sidebar too) and a composer that steers. Neither screen borrows the other's chrome.
