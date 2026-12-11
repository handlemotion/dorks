# Onboarding design brief

**First run names and faces your primary dork** (`MeetYourDork` in `apps/web/src/components/NewDorkDialog.tsx`, docs/modes.md
"Primary dork"). Home with no dork yet is one centred column, after v0's empty home: the dork's face (96px), a name field with the
dice that re-rolls the face, and one full-width button, "Start <name>". No heading and no explainer: the face and the field say it. The dork starts at once and
its first message asks it to introduce itself; it becomes the member's primary, and from then on home opens its thread.

Only what the dork's brain needs is asked here, as rows of the setup checklist (`SetupStatus` with `only`, `dorkSetupSteps` in
`apps/web/src/lib/onboarding.ts`):

| Brain | Asked at first run |
|---|---|
| Pi (the first choice where the server offers it) | Connect Claude: Pi runs on the Claude subscription, with no box |
| Claude Code | Connect Boat, an agent sign-in, and Boat's base snapshot: the dork runs in a box |

**GitHub is never asked up front.** A dork works in no repository; GitHub (and Boat, for a Pi dork) is needed only when a worker starts
in one, and the dork asks for it by card then: the Worker tags the refused `dork_create` (`412 setup_needed`, marker from
`packages/shared` `setupNeed.ts`) and the dork's thread draws it as a Connect Boat or Connect GitHub card (`components/SetupCard.tsx`)
with that step's checklist row, which reads "Connected" once it is done. The full checklist (`SetupStatus`, every row) stays under the New coding worker form
on the Workers page.

| Row | How it gets done |
|---|---|
| Connect Boat | **Sign in** starts Boat's OAuth sign-in (`POST /api/boat/sign-in`, dorks-cloud `src/runtime/boatAuth.ts`) and opens it in the browser. Without the Worker's Boat OAuth app, **Add key** opens Settings › Connections |
| Connect an agent | Sign in with Claude, or a pasted token. Codex and Antigravity are in Settings |
| Connect GitHub | An owner or admin installs the Dorks GitHub App (**Connect**, GitHub's round trip comes back to the app); a member sees "Ask an admin" ([GitHub](github.md)) |
| Prepare Boat | Done as soon as Boat is connected: workers start from Dorks' published base snapshot (dorks-cloud `src/runtime/baseSnapshot.ts`) |

The rest of this brief describes the site's full-page flow (`apps/site/src/components/Onboarding.tsx`, `@dorks/onboarding`): four
full-page steps from nothing to a first worker, where only what the owner has to type is a step.

## What the references taught us

Studied on Mobbin (web, desktop-class onboarding): Linear, Twenty, Air, Sana.

| Reference | Take |
|---|---|
| [Linear onboarding](https://mobbin.com/flows/cbaf58a9-fd84-4afe-b214-e65b24484013) | The model to copy. Centered column on an empty page: logo or nothing, one heading, one muted sentence, one form or one button, tiny progress dots pinned to the bottom, and a quiet text link ("I'll do this later") under the primary button for optional steps. No navigation chrome until the end. |
| [Linear workspace step](https://mobbin.com/flows/cbaf58a9-fd84-4afe-b214-e65b24484013) | A single card with labeled fields and one primary button below it. Fields explain themselves with a sentence, not a tooltip. |
| [Twenty onboarding](https://mobbin.com/flows/c05af68f-a703-4104-8e9a-c92c82cafc9d) | Inline field errors in plain words ("Name can not be empty"), and the primary button stays disabled until the step can succeed. |
| [Air onboarding](https://mobbin.com/flows/8c0164d5-3370-4300-b87d-b97910b917dd) | One question per screen reads calmer than a long form. Avoid the modal-over-app pattern: our steps are the whole window. |
| [Sana invite](https://mobbin.com/flows/e544fc0c-bc6b-4e45-b693-74f9541b7d6a) | Heavy rounding and a quiet panel on a calm background make a single action feel safe. |

## Rules

1. **One step, one page.** A 450px column: a heading, one sentence, the step's content, then the step buttons. A single field stands on its own (no card, no label: the heading names it); a card is only for content that needs grouping, like the intro list or a list of things to connect. No sidebar, no app chrome, no step list. Copy is two lines at most, in the subtitle and in dialogs: if it wraps to three, cut it (details belong in the docs, or in the error when something fails). The design is in Figma (Dorks file, `(1) /intro` and `(3) /ai`); Boat and GitHub follow the same layout.
2. **Progress is four dots**, bottom center, the current one in the brand blue (`bg-brand`). Not clickable: steps are answered in order. The route renders each step from one `Record<OnboardingStepId, View>` and the dots from the same `step`, so they cannot disagree.
3. **Step buttons are 40px pills, centered under the card**: Back (ghost, from step two) and the primary action ("Let's go", "Continue"). Pills are only for moving between steps; every other button and input is 6px (`--control-radius`). Controls on these pages are 40px (`lg`), where the app uses 36 or 32. The primary is never disabled for validation: pressing it with something missing toasts what is missing. It is only disabled while it works, and shows `…ing` then.
4. **No skips.** Every step is required to create a worker. Anything that is not a question for the owner (the base snapshot) is not a step.
5. **Validation and failures are toasts**, bottom right (`notify` in `Frame.tsx`, the app-wide Sonner `Toaster` in `main.tsx`), in plain words. Nothing is written under the fields, and no stack traces.
6. **Resumable.** The workspace's settings decide where you start (`onboardingDone` in `apps/web/src/lib/onboarding.ts`). Quit at step three and the app reopens at step three. The intro shows once (`localStorage`), and only when nothing is configured yet. The last step leaves only once the refreshed settings say onboarding is answered, so the app does not bounce back.
7. **Secrets are write-only.** Token inputs are `type=password`, are cleared after saving, and a saved one shows as a placeholder ("A key is saved"), never its value.
8. **Tokens only.** The page is the flat app fill (`app-backdrop`, `#f2f2f2`); cards and lone fields are `bg-surface` with the `--surface-line` hairline in light (white on `#f2f2f2` is under 1.15:1, see `contrast.mjs`). New session's one decoration is the loader's five dorks above the composer (`components/NewSessionDorks.tsx`), drifting slowly, with the dork's own face in the centre when the session starts under one.
9. **Connect lists.** The AI and GitHub steps are a card of 48px rows (`List` in `@dorks/onboarding/list`): logo, name, and Connect / Connected / Soon. A row only shows its state; connecting is a separate action, so it opens a dialog (`ConnectDialog`) with the instructions, the field, Cancel and Save. Rows never expand in place. Provider logos come from svgl (`LOGOS` in `@dorks/ui/logo`).

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | Intro: heading, a card of what Dorks is, Let's go | any setting exists, or the owner pressed Get started |
| 2 | Boat API key, checked with `POST /api/boat/check` before it is saved (`apps/web/src/lib/boat.ts`; the Worker has no such route, so the check fails there) | `boatKey` |
| 3 | AI: rows for Claude (Sign in with Claude, or a pasted token), Codex (Sign in with ChatGPT), Antigravity and Grok (Soon, not supported yet). One of them is enough | `claudeToken`, the Codex sign-in |
| 4 | GitHub: one row; its dialog says what connecting shares | `github.configured` |

Then the app opens on home, where first run names the primary dork.

## Window chrome (desktop)

The onboarding window shows no traffic lights; the main app does. The page calls `invoke('set_window_mode', { mode: 'onboarding' })` on entering onboarding and `{ mode: 'app' }` when the app view mounts (it is a no-op in a browser). The shell owns what each mode means (title bar, window size). The top 40px of every onboarding page is a drag region (`data-tauri-drag-region`) because the window has no title bar in this mode.

## The Worker's side

- **Progress is derived, not stored.** Which steps are done comes from the settings the Worker already keeps (`cloudSettings`: the org's
  secrets, GitHub App installations and base snapshot); there is no separate onboarding record to drift out of sync. Only "pressed Get
  started" lives in the browser.
- **One gate for a new worker** (dorks-cloud `src/runtime/engine.ts`): in a personal workspace, the owner's GitHub authorization for a
  repository worker; then the build, the agent's sign-in, Boat and the base snapshot, so the refusal (`412 onboarding_incomplete`)
  names the next thing to do.
