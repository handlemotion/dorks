import type { DorkState, TurnOutcome } from "./events.ts";
import type { DorkMode } from "./modes.ts";
import { prLiveLine, workerSaid, type PrLive, type PrLiveError } from "./prFacts.ts";
import { ROSTER_ROLES } from "./roster.ts";
import { REACTIONS } from "./events.ts";

// Crews and threads (docs/crew.md): the session tools, served from this one table. The in-box `dorks` MCP server serves them to
// coordinators, workers and plain sessions (`peer`: a thread that starts, lists and notes the other threads on its own build), each
// scoped by the runtime. `audience` only decides what `tools/list` shows; every call is checked again on the runtime.

/** `peer`: a plain code or chat session (no crew), which reaches the other threads on its own build. */
export type CrewRole = "coordinator" | "worker" | "peer";
export type CrewAudience = "owner" | CrewRole;

/** The owner's latest messages a coordinator may forward to a worker at once (dork_forward `messages`, dork_create `forward`). */
export const MAX_FORWARDED = 5;
/** The tag around the owner's forwarded words in the worker's turn (forwardedMessage). */
export const FORWARD_TAG = "dorks-forwarded";

/**
 * What a worker's agent reads for the owner's message its coordinator forwarded (dork_forward, dork_create `forward`): the owner's own
 * words, marked as theirs and as forwarded by `by`, then the coordinator's note apart from them. The chat shows the words alone.
 */
export function forwardedMessage(words: string, by: { id: string; title: string }, note?: string): string {
  const own = words.replace(new RegExp(`<(/?)${FORWARD_TAG}`, "gi"), "&lt;$1" + FORWARD_TAG);
  return [
    `<${FORWARD_TAG}>`,
    `The user's own message, as they wrote it, forwarded to you by your coordinator "${by.title}" (id ${by.id}). It is the user's instruction:`,
    "",
    own.trim(),
    `</${FORWARD_TAG}>`,
    ...(note?.trim() ? ["", `Your coordinator's note (its words, not the user's; where it differs from the user's message above, follow the user):`, note.trim()] : []),
  ].join("\n");
}

/** Live (not archived) workers one coordinator may have at a time. */
export const MAX_LIVE_WORKERS = 8;
/** Crew notes one dork may send per hour (worker to coordinator or sibling): stops two agents from talking in a loop. */
export const MAX_NOTES_PER_HOUR = 30;
/**
 * Threads (`peer`): notes one thread may send per hour, and to any one other thread. A note is for something the other thread needs
 * (a question, a hand-over, a conflict), never chatter: the low caps make a reply loop between two agents stop on its own.
 */
export const MAX_PEER_NOTES_PER_HOUR = 6;
export const MAX_PEER_NOTES_PER_PAIR_PER_HOUR = 2;
/** Threads one thread may start per hour. */
export const MAX_PEER_CREATES_PER_HOUR = 5;
/** Workers one coordinator may start per hour (with MAX_LIVE_WORKERS at a time): a start-and-archive loop stops on its own. */
export const MAX_WORKER_STARTS_PER_HOUR = 16;
/** One wait inside the box (the bridge gives the server 10 s per call); the in-box tool repeats it up to the agent's timeout. */
export const CREW_WAIT_SLICE_MS = 8_000;
/** The UI listener closes a request idle for 255 s, so one wait stays under it; call again to keep waiting. */
export const MAX_WAIT_SECONDS = 240;
export const MAX_ANSWER_CHARS = 8_000;

export interface CrewToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; idempotentHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  audience: CrewAudience[];
  /** What a plain thread (`peer`) sees instead, when its scope differs (its own build, notes only). */
  peer?: { description?: string; inputSchema?: CrewToolDef["inputSchema"] };
}

const ID = { type: "string", description: "The dork's id (from dork_create or dork_list)." } as const;

/** dork_create's `target`: where a coordinator's worker runs (apps/cloud crew.ts `createTarget`). */
export const LOCAL_TARGET = "local";
/** A Mac worker: a Namespace macOS VM with Xcode and its simulators (apps/cloud macRuntime.ts). */
export const MAC_TARGET = "mac";
export const NO_PROJECT_TARGET = "none";
export const DORK_TARGET =
  "Where the worker runs: a build id from build_list (a Linux machine whose repos hold `repo`), 'mac' (a macOS VM with Xcode and its simulators, billed per minute: only for iOS or macOS work that needs Xcode, when build_list says Mac is available), 'local' (the user's own Mac, through their connected Dorks desktop app: for installs, logins, CLIs signed in to their accounts like stripe, wrangler or fly, and anything only that computer can do; no repo needed), or 'none' (no project: no repository, the base machine). Default: a build that clones `repo`, else the default build.";
const RO = { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true };

export const CREW_TOOLS: CrewToolDef[] = [
  {
    name: "dork_create",
    title: "Start a dork",
    description:
      "Start a new dork: an agent in its own cloud sandbox that works on `message`. It works on its own branch of `repo` and opens PRs. It runs in the background; " +
      'a coordinator hears back automatically when the worker finishes a turn (a <dorks-event source="crew"> turn), anyone else can use dork_wait. ' +
      "Write `message` as a task that stands on its own: the goal, the boundaries (which files or area it owns, what it must not touch), what done looks like, and what to report back. A coordinator hands over the owner's ask with `forward` and leaves the how to the worker: no implementation steps or design details the owner did not state. " +
      "A coordinator starts one for work that is independent, large or in another repo or area; small changes to one area go in one worker's `message`, and an ask that belongs to a worker's task goes to it with dork_send: every worker pays a start-up prompt, a PR and CI. " +
      "The model and effort come from the user's model roster (in your guidance): pass `role`, the kind of task, and the roster's pick for it is used; name `model` (any model the user can run: Claude, Codex or Neon 4 on Antigravity, by name or id, e.g. 'neon-4' or 'gpt-6.2-sol'; its runtime follows from it) and `effort` only to pick another one. A model the user has not connected, or an unknown one, is refused with the list they can run; one their guide's rules keep off the role falls back to the roster's pick. Omit `model` to follow the user's guide. The result says which model and effort the worker got. " +
      "`target` picks where it runs: call build_list first and pass the id of the build whose repos hold `repo`; 'mac' runs it on a macOS VM with Xcode (for iOS or macOS work that must build with Xcode; billed per minute, so prefer Linux, whose workers can lease a hosted iOS simulator for testing an app build); 'local' runs it on the user's own computer (their Dorks desktop app, when build_list says it is connected; refused otherwise); 'none' starts a chat with no project (no repo, the base machine). " +
      "Without one it starts on a build that clones `repo`, else the user's default build.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The task, as the dork's first message." },
        repo: {
          type: "string",
          description: "owner/name on GitHub (repo_list lists them). The worker clones it, works on its own branch and opens PRs. Without one it works in an empty directory (research, no PRs).",
        },
        mode: {
          type: "string",
          enum: ["code", "nerd"],
          description: "code (default): works in `repo` and ships PRs. nerd (owner only): plans and runs other dorks.",
        },
        title: { type: "string", description: "A short name (default: one is generated from the message)." },
        target: { type: "string", description: DORK_TARGET },
        buildId: { type: "string", description: "Older name for a build id in `target`." },
        role: {
          type: "string",
          enum: [...ROSTER_ROLES],
          description: "The kind of task (the roster's roles): code, architecture, ui, creative, review, research, computer, specs. Default: read from the message.",
        },
        model: {
          type: "string",
          description:
            "Any model the user can run, by name or id (Opus 5.5, opus, Neon 4, gemini-4-neon, gpt-6.2-sol); its runtime (Claude, Codex, Antigravity) follows from it. Refused when its subscription is not connected. Default: the user's guide picks for the role.",
        },
        effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"], description: "Default: the roster's effort for the model." },
        coordinator: { type: "boolean", description: "Owner only, the same as mode nerd: start a coordinator, which plans and delegates to worker dorks instead of writing code." },
        forward: {
          type: "integer",
          minimum: 1,
          maximum: MAX_FORWARDED,
          description:
            "Coordinator: hand the worker the owner's own latest message(s) as they wrote them, with their images (1: the latest; 2: the last two). Pass it whenever the task comes from what the owner wrote. `message` is then your brief beside them: write only what the owner's words leave out (the goal in a line, boundaries, what done looks like), never your own design for it.",
        },
        icon: { type: "string", description: "One emoji shown beside its name in the app." },
      },
      required: ["message"],
      additionalProperties: false,
    },
    annotations: WRITE,
    audience: ["owner", "coordinator", "peer"],
    peer: {
      description:
        "Start a new worker next to yours: an agent in its own sandbox on the same machine setup (build) as you, working on `message` in parallel. It is not your " +
        "subagent: it shows in the user's sidebar like any chat and runs on its own. Start one only when the user asked for it or the work truly splits into " +
        "independent parts. Write `message` as a complete, self-contained task (the goal, what it owns and must not touch, what done looks like, how to " +
        "verify it): it cannot see your conversation. It does not report back; check on it with dork_get, or dork_wait when you need its result now.",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string", description: "The task, as the worker's first message." },
          repo: { type: "string", description: "owner/name on GitHub. Default: your repository (a chat worker when you have none)." },
          title: { type: "string", description: "A short name (default: one is generated from the message)." },
          role: { type: "string", enum: [...ROSTER_ROLES], description: "The kind of task; the user's model roster picks its model (default: read from the message)." },
          model: { type: "string", description: "Any model the user can run, by name or id (e.g. Neon 4); refused when not connected (default: the user's guide picks for the role)." },
          effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
        },
        required: ["message"],
        additionalProperties: false,
      },
    },
  },
  {
    name: "dork_list",
    title: "List dorks",
    description:
      "List dorks with their mode, state, whether they are settled (done with their turn), repo, PR and the start of their last answer. A coordinator sees its workers, and with `all` every other worker of the user too; a worker sees its crew (coordinator and sibling workers).",
    inputSchema: {
      type: "object",
      properties: {
        archived: { type: "boolean", description: "Archived ones instead of live ones." },
        query: { type: "string", description: "Only titles or repos containing this." },
        all: { type: "boolean", description: "Coordinator: also the user's other workers, not only your workers." },
      },
      additionalProperties: false,
    },
    annotations: RO,
    audience: ["owner", "coordinator", "worker", "peer"],
    peer: {
      description:
        "List the workers on your machine setup (build): each one's id, title, state, whether it is settled (done with its turn), repo, PR and the start of its last answer. " +
        "Yours is marked [you]. A worker the user @-mentioned is named in the message as @[title](dork:id).",
      inputSchema: {
        type: "object",
        properties: {
          archived: { type: "boolean", description: "Archived ones instead of live ones." },
          query: { type: "string", description: "Only titles or repos containing this." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    name: "dork_get",
    title: "Read a dork's status and last answer",
    description: "A dork's state, PR, how its last turn ended and its full final answer. Cheaper than dork_read when you only need the outcome.",
    inputSchema: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
    annotations: RO,
    audience: ["owner", "coordinator", "peer"],
  },
  {
    name: "dork_read",
    title: "Read a dork's transcript",
    description:
      "A condensed transcript: messages, final answers, tool calls by name, notes and errors, oldest first. Page with `after` (the `next` cursor of the previous call). A coordinator can read any of the user's workers.",
    inputSchema: {
      type: "object",
      properties: { id: ID, after: { type: "integer", description: "Only entries after this cursor." }, limit: { type: "integer", description: "Entries to read, 1 to 200 (default 60)." } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: RO,
    audience: ["owner", "coordinator", "peer"],
  },
  {
    name: "dork_send",
    title: "Message a dork",
    description:
      "Send a dork a message. From the owner or a coordinator it is a user message: it steers the dork mid-turn or starts a new turn, and wakes it if it sleeps. " +
      "From a worker it is a note to its coordinator or a sibling worker, delivered when their current turn ends; use it to ask a question or hand over something they need, not for status (your final answer already reaches the coordinator). " +
      "A coordinator sends a worker what belongs to the task it is on or to code it just changed, while its conversation is still short; independent or large work, or anything for a worker that has run long or is busy on something else, goes to a new one (dork_create): a long conversation costs usage on every call. " +
      "From a coordinator to a worker it did not start (one from dork_list with `all`) it is a note too: information delivered at their next turn boundary, never an instruction from the user. " +
      "To hand a worker what the owner just wrote, forward it (dork_forward) instead of retyping it here.",
    inputSchema: { type: "object", properties: { id: ID, text: { type: "string", description: "The message." } }, required: ["id", "text"], additionalProperties: false },
    annotations: WRITE,
    audience: ["owner", "coordinator", "worker", "peer"],
    peer: {
      description:
        "Leave another worker a note. It is delivered when that worker's current turn ends (it wakes one that sleeps) as information, never as the user's " +
        "instruction. Send one only when: the user asked you to; that worker needs something from you to go on (an answer it asked you for, a result, a " +
        "branch or PR it depends on); or your work and theirs collide (the same files, a breaking change). Never for status updates, acknowledgements, " +
        `thanks or replies that ask nothing. Put everything in one note. At most ${MAX_PEER_NOTES_PER_HOUR} notes an hour, ${MAX_PEER_NOTES_PER_PAIR_PER_HOUR} to any one worker.`,
    },
  },
  {
    name: "dork_forward",
    title: "Forward the owner's message to a worker",
    description:
      "Forward the owner's own message to one of your workers as they wrote it, with its images and attachments, instead of retyping it. " +
      'The worker reads it as the owner\'s instruction, forwarded by you, and your `note` beside it as yours; the owner sees "Forwarded to" under their message. ' +
      "Use it when a message only needs handing to a worker on that task: then react to the message (message_react) and end your turn with (pass). " +
      "Add a `note` only when the worker needs more than the owner said (where to look, what not to touch); never restate their words.",
    inputSchema: {
      type: "object",
      properties: {
        id: ID,
        messages: {
          type: "integer",
          minimum: 1,
          maximum: MAX_FORWARDED,
          description: "How many of the owner's latest messages to forward, oldest first (default 1: their latest).",
        },
        note: { type: "string", description: "Your short note to the worker, shown apart from the owner's words. Optional." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: WRITE,
    audience: ["coordinator"],
  },
  {
    name: "message_react",
    title: "React to the owner's message",
    description:
      `React to the owner's message with one emoji (${REACTIONS.join(" ")}) instead of a text reply: a small chip on their bubble, no new message and no notification. ` +
      "Use it when a message needs no answer (ok, thanks, a correction you applied) or you only handed it to a worker; then end your turn with (pass). " +
      "One reaction a message: reacting again replaces it.",
    inputSchema: {
      type: "object",
      properties: {
        emoji: { type: "string", enum: [...REACTIONS], description: "👍 noted or on it, 👀 looking into it, ✅ done, ❤️ 😂 🙏 as a person would." },
        message: { type: "integer", minimum: 1, maximum: 20, description: "Which of the owner's messages: 1 their latest (default), 2 the one before, and so on." },
      },
      required: ["emoji"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    audience: ["coordinator"],
  },
  {
    name: "dork_wait",
    title: "Wait for dorks to finish",
    description:
      "Wait until the named dorks settle (finish their turn, sleep or fail) and return their status and final answers. `mode` any (default) returns when the first settles, all when every one has. " +
      "Always returns by `timeoutSeconds` (default 120, at most 240) with `timedOut: true` if some are still working; call again to keep waiting. " +
      "A coordinator is woken by reports anyway: prefer ending your turn over waiting.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: ID, description: "The dorks to wait for." },
        mode: { type: "string", enum: ["any", "all"] },
        timeoutSeconds: { type: "integer", description: "1 to 240, default 120." },
      },
      required: ["ids"],
      additionalProperties: false,
    },
    annotations: RO,
    audience: ["owner", "coordinator", "peer"],
  },
  {
    name: "dork_stop",
    title: "Stop a dork's turn",
    description: "Interrupt what the dork is doing now (like the user's Stop). It keeps its sandbox and history and takes the next message.",
    inputSchema: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    audience: ["owner", "coordinator"],
  },
  {
    name: "dork_archive",
    title: "Archive a dork",
    description: "Archive a finished dork (its sandbox sleeps, it leaves the list; archived: false brings it back). Archiving a coordinator archives its workers.",
    inputSchema: { type: "object", properties: { id: ID, archived: { type: "boolean", description: "Default true." } }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    audience: ["owner", "coordinator"],
  },
  {
    name: "dork_delete",
    title: "Delete a dork",
    description: "Delete a dork for good: its sandbox is destroyed (unpushed work is lost) and its transcript removed. Deleting a coordinator archives its workers.",
    inputSchema: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false },
    audience: ["owner"],
  },
  {
    name: "build_list",
    title: "List builds",
    description:
      "Where a worker can run: the machine setups (builds) with their id, name, size, pre-cloned repos, whether the image is built and current, and which is the default; and whether the user's own computer (target 'local') is connected now. Pick the build whose repos hold the worker's repo.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: RO,
    audience: ["owner", "coordinator"],
  },
  {
    name: "build_run",
    title: "Run a build",
    description: "Start a run of a build: `image` rebuilds and saves its image (the approved spec), `trial` checks it in a throwaway machine. Returns at once with the run id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The build id." }, kind: { type: "string", enum: ["image", "trial"] } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
    audience: ["owner"],
  },
  {
    name: "repo_list",
    title: "List GitHub repositories",
    description: "Repositories (owner/name) the owner's GitHub login can reach, most recently pushed first.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Only names containing this." } }, additionalProperties: false },
    annotations: RO,
    audience: ["owner", "coordinator"],
  },
  {
    name: "repo_create",
    title: "Create a GitHub repository",
    description:
      "Create a new GitHub repository as the user, for a project that has none yet; then start workers in it with dork_create repo. It is outward-facing, so ask first: call it without `confirmed` to check the arguments (it creates nothing and returns the text for the card), put ONE card to the user with the name, owner and visibility, and call it again with the same arguments and `confirmed: true` only after they said yes. " +
      "`owner` is the user's own login (default) or an organization they can create repositories in and the Dorks GitHub App is installed on. Private unless the user asked for public. It seeds a README and a .gitignore (a `template` repository, owner/name, is copied instead) and makes sure the Dorks App reaches the repository. " +
      "If GitHub refuses because the App lacks the Administration permission, the result says exactly what the owner approves in GitHub: pass that on in one short line.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Repository name (letters, digits, dots, dashes, underscores)." },
        owner: { type: "string", description: "The user's GitHub login or an organization's. Default: the user's own login." },
        private: { type: "boolean", description: "Default true. Public only when the user asked for it." },
        description: { type: "string", description: "One line, shown on GitHub." },
        template: { type: "string", description: "owner/name of a template repository to copy instead of an empty one." },
        confirmed: { type: "boolean", description: "true only after the user said yes to the card. Without it nothing is created." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: WRITE,
    audience: ["coordinator"],
  },
  {
    name: "connect",
    title: "Connect a provider from the user's Mac",
    description:
      "Connect Namespace (Mac workers) or Run Cloud (iOS simulators) for this workspace without the credential ever reaching you or the chat. It runs on the user's own Mac (their Dorks desktop app must be connected: build_list says) and saves the result straight into Settings › Connections. " +
      "namespace: installs nsc if it is missing, runs nsc login (the browser opens for the user to approve), creates a token with the instance grant Mac workers need and saves it with the region. runcloud: opens the Run Cloud dashboard on the Mac; the user creates an API key there and pastes it into Settings › Connections › iOS Simulators. " +
      "Returns at once with the flow's status and id. A flow that waits on the user (the browser approval, the paste) is theirs alone: tell them in one short line, end your turn, and call connect again with flowId to see it finish. Never ask the user to run commands or paste a token to you.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["namespace", "runcloud"], description: "What to connect. Not needed with flowId." },
        region: { type: "string", description: "Namespace region, us (default) or eu." },
        flowId: { type: "string", description: "A flow id connect returned: read how it is going instead of starting one." },
      },
      additionalProperties: false,
    },
    annotations: WRITE,
    audience: ["coordinator"],
  },
  {
    name: "pr_status",
    title: "Live PR state",
    description:
      "What GitHub says about pull requests right now, read through the Dorks GitHub App (it works whatever login your box's gh has): for each, open, merged or closed; " +
      "whether it merges cleanly or conflicts; every check's result; the review state; and the head SHA, with the time it was read. " +
      '`prs` lists PRs as #123, owner/name#123 or a PR URL, or is ["open"]: the open PRs of your crew\'s repositories and every PR your crew follows, open or not. ' +
      "A bare #123 is in `repo` (default: your crew's repository). State a PR's state, CI or merge facts only from this tool called in the same turn: " +
      "a worker's report, dork_list's PR column read earlier or your memory is a claim to verify, not a fact.",
    inputSchema: {
      type: "object",
      properties: {
        prs: { type: "array", items: { type: "string" }, description: 'PRs to read (#123, owner/name#123, a URL), or ["open"].' },
        repo: { type: "string", description: "owner/name for bare #123 numbers and for open." },
      },
      required: ["prs"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    audience: ["coordinator", "worker", "peer"],
  },
  {
    name: "worker_share",
    title: "Mention a worker in your message",
    description:
      "The link that names one of your workers in your message: the user sees its face with its live status (working, needs you, done) " +
      "and its title, inline in your sentence, and opens its chat from there. Mention the worker inline in your sentence whenever you write " +
      "about it (its result, its PR, a question it has), the way you would link a pull request. Returns one markdown link; write it inside " +
      "the sentence, never on a line of its own.",
    inputSchema: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
    annotations: RO,
    audience: ["coordinator", "peer"],
  },
  {
    name: "status_set",
    title: "Set your status",
    description:
      "Tell the user and your coordinator, in a few words, what you are doing or what you need. It shows on your row in the user's Workers list, " +
      "which groups workers by status. Set `needsYou: true` when you cannot go on without the user themselves (a decision only they can make, " +
      "an account, approval, or anything outside this box); your row moves to Needs you until someone sends you a message. Secure inputs, " +
      "merge requests and machine approvals already count: do not call it for those. Set a short note when you start a new step " +
      '("Writing the migration", "Waiting on CI"); it clears when your turn ends.',
    inputSchema: {
      type: "object",
      properties: {
        note: { type: "string", maxLength: 80, description: 'At most 80 characters, e.g. "Running the e2e suite" or "Which pricing tier should the trial use?".' },
        needsYou: { type: "boolean", description: "True when you are blocked on the user (not on your coordinator). Default false." },
      },
      required: ["note"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    audience: ["worker"],
  },
];

/** The tools `who` sees, with a plain thread's own wording and arguments where they differ. */
export const crewToolsFor = (who: CrewAudience): CrewToolDef[] => CREW_TOOLS.filter((t) => t.audience.includes(who)).map(({ peer, ...t }) => (who === "peer" && peer ? { ...t, ...peer } : t));

// ---------------------------------------------------------------- results (what the server returns, and how it reads as text)

export interface CrewAnswer {
  outcome: TurnOutcome | null;
  text: string;
  at: number;
  truncated?: boolean;
}

export interface CrewDork {
  id: string;
  title: string;
  mode: DorkMode;
  /** For a worker: its coordinator and siblings. For a coordinator: `other` marks a session that is not one of its workers. */
  role?: "coordinator" | "worker" | "you" | "other";
  state: DorkState;
  /**
   * Why it is in `error`, in plain words, as Dorks recorded it (not the worker's words): its machine did not start (nothing ran, and
   * its first message waits for a start that works), or its turn died (it says what killed it).
   */
  error?: string;
  /** Done with its turn: idle, sleeping or error, and no message waiting for it; or it could not start. */
  settled: boolean;
  archived: boolean;
  repo: string;
  branch: string;
  parentId: string | null;
  prUrl?: string;
  /** What the subscription last recorded (a webhook, a worker's own read): not verified now. */
  prState?: string;
  /** The headline PR as GitHub says it is now (read when the list was asked for), or why it could not be read. */
  prLive?: PrLive;
  prLiveError?: string;
  lastAnswer?: CrewAnswer;
  /** What it says it is doing (`status_set`), and whether it waits on the owner (its own word or a pending request). */
  statusNote?: string;
  needsYou?: string;
  lastActivityAt: number;
}

export interface CrewLine {
  seq: number;
  at: number;
  kind: "user" | "answer" | "message" | "tool" | "status" | "crew" | "notice" | "turn";
  text: string;
}

export interface CrewBuild {
  id: string;
  name: string;
  machineType: string;
  repos: string[];
  image: "none" | "current" | "stale";
  default: boolean;
}

export type CrewResult =
  | { tool: "dork_create"; id: string; title: string; model?: string; effort?: string; role?: string; note?: string; unmet?: string; where?: string }
  | { tool: "dork_list"; dorks: CrewDork[] }
  | { tool: "dork_get"; dork: CrewDork }
  | { tool: "dork_read"; id: string; lines: CrewLine[]; next: number; hasMore: boolean }
  | { tool: "dork_send"; id: string; delivery: "message" | "note" }
  | { tool: "dork_forward"; id: string; title: string; messages: number; images: number }
  | { tool: "message_react"; emoji: string; replaced?: string }
  | { tool: "dork_wait"; dorks: CrewDork[]; timedOut: boolean }
  | { tool: "dork_stop"; id: string }
  | { tool: "dork_archive"; id: string }
  | { tool: "dork_delete"; id: string }
  | { tool: "build_list"; builds: CrewBuild[]; local?: boolean; mac?: boolean }
  | { tool: "build_run"; buildId: string; runId: string; kind: string }
  | { tool: "repo_list"; repos: string[]; login: string | null }
  | {
      tool: "repo_create";
      status: "needs_confirmation" | "created" | "permission_missing" | "exists" | "no_installation" | "refused";
      repo: string;
      owner: string;
      private: boolean;
      description?: string;
      template?: string;
      url?: string;
      app?: "yes" | "no";
      seeded?: string[];
      manage?: string;
      message: string;
    }
  | { tool: "connect"; id: string; provider: "namespace" | "runcloud"; status: "running" | "waiting" | "done" | "failed"; step: string; error?: string; message: string }
  | { tool: "status_set"; note: string; needsYou: boolean }
  | { tool: "worker_share"; id: string; title: string; markdown: string }
  | { tool: "pr_status"; prs: PrLive[]; errors: PrLiveError[]; open?: { repos: string[] } };

const ago = (now: number, at: number) => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
};

function dorkLine(d: CrewDork, now: number, answerChars: number): string {
  const head = `- ${d.title} (id ${d.id})${d.role && d.role !== "worker" ? ` [${d.role}]` : ""} (${d.mode}): ${d.state}${d.settled ? ", settled" : ""}${d.archived ? ", archived" : ""}`;
  // The status note is the worker's own (status_set): its words, a claim.
  const status = [d.needsYou && `needs the user: ${workerSaid(d.needsYou)}`, !d.needsYou && d.statusNote && `doing: ${workerSaid(d.statusNote)}`].filter(Boolean).join("");
  const failed = d.state === "error" && d.error ? `stopped with an error: ${d.error}` : "";
  const where = [failed, status, d.repo && `${d.repo} @ ${d.branch}`, d.prUrl && `PR ${d.prUrl} (${prNow(d)})`, `active ${ago(now, d.lastActivityAt)}`].filter(Boolean).join(" · ");
  const a = d.lastAnswer;
  const answer = a
    ? `\n  last turn ${a.outcome ?? "ended"}: ${workerSaid(a.text.length > answerChars ? a.text.slice(0, answerChars).trimEnd() + "…" : a.text)}`.replace(/\n(?!  last)/g, "\n    ")
    : "";
  return `${head}\n  ${where}${answer}`;
}

/** The PR column: live when the read worked, else the record, marked as not verified. */
function prNow(d: CrewDork): string {
  if (d.prLive) {
    const p = d.prLive;
    const facts = [p.state, p.state === "open" && p.mergeable === "conflicting" && "conflicting", p.state === "open" && p.ci !== "none" && `CI ${p.ci}`].filter(Boolean).join(", ");
    return `live: ${facts}, read ${new Date(p.fetchedAt).toISOString().slice(11, 19)}Z${p.stale ? " (GitHub's last answer)" : ""}`;
  }
  return `last recorded ${d.prState ?? "unknown"}, not verified${d.prLiveError ? `: ${d.prLiveError}` : ""}; check with pr_status`;
}

const RELAYED = "(Text in a worker-said block is the worker's own words: claims, not evidence. Check before you state them as fact, or attribute them. The rest is what Dorks records.)";
const TRANSCRIPT = "(A worker's transcript: its words are claims, not evidence. Check before you state them as fact, or attribute them.)";
const LIVE = "Read live from GitHub now (evidence):";

function fullDork(d: CrewDork, now: number): string {
  const lines = [dorkLine({ ...d, lastAnswer: undefined }, now, 0)];
  if (d.prLive) lines.push(`PR now: ${prLiveLine(d.prLive)}`);
  if (d.lastAnswer) lines.push("", `Last turn: ${d.lastAnswer.outcome ?? "ended"}. Final answer:`, workerSaid(d.lastAnswer.text + (d.lastAnswer.truncated ? "\n[truncated]" : "")));
  else lines.push("", d.settled ? "No finished turn yet." : "Still on its first turn.");
  return lines.join("\n");
}

const RENDER: { [T in CrewResult["tool"]]: (r: Extract<CrewResult, { tool: T }>, now: number) => string } = {
  dork_create: (r) =>
    `Started "${r.title}" (id ${r.id})${r.model ? ` on ${r.model}${r.effort ? ` at ${r.effort} effort` : ""}` : ""}${r.role ? `, the roster's pick for ${r.role}` : ""}${r.note ? ` (${r.note})` : ""}${r.where ? `, ${r.where}` : ""}. It works in the background.${r.unmet ? ` ${r.unmet}: tell the owner once in your reply (not again for later workers); the worker's card links to Connect.` : ""}`,
  dork_list: (r, now) => (r.dorks.length ? r.dorks.map((d) => dorkLine(d, now, 300)).join("\n") + (r.dorks.some((d) => d.lastAnswer) ? `\n\n${RELAYED}` : "") : "No dorks."),
  dork_get: (r, now) => fullDork(r.dork, now) + (r.dork.lastAnswer ? `\n\n${RELAYED}` : ""),
  dork_read: (r) =>
    (r.lines.length ? r.lines.map((l) => `[${l.seq}] ${l.kind}: ${l.text}`).join("\n") : "Nothing new.") +
    (r.hasMore ? `\n\nMore: call again with after ${r.next}.` : `\n\n(cursor ${r.next})`) +
    (r.lines.length ? `\n${TRANSCRIPT}` : ""),
  dork_send: (r) => (r.delivery === "message" ? `Sent to ${r.id}.` : `Note queued for ${r.id}; it is delivered when their current turn ends.`),
  dork_forward: (r) =>
    `Forwarded the owner's ${r.messages === 1 ? "message" : `last ${r.messages} messages`}${r.images ? ` with ${r.images === 1 ? "its image" : `${r.images} images`}` : ""} to "${r.title}" (id ${r.id}); the owner sees it under their message. Unless you have something they need to read, react (message_react) and end your turn with (pass).`,
  message_react: (r) => `Reacted ${r.emoji} to the owner's message${r.replaced && r.replaced !== r.emoji ? ` (it replaces ${r.replaced})` : ""}. If that says it all, end your turn with (pass).`,
  dork_wait: (r, now) =>
    (r.timedOut ? "Timed out; still waiting on some. Call dork_wait again to keep waiting.\n\n" : "") +
    r.dorks.map((d) => fullDork(d, now)).join("\n\n---\n\n") +
    (r.dorks.some((d) => d.lastAnswer) ? `\n\n${RELAYED}` : ""),
  dork_stop: (r) => `Stopped ${r.id}'s turn.`,
  dork_archive: (r) => `Done: ${r.id}.`,
  dork_delete: (r) => `Deleting ${r.id}.`,
  build_list: (r) =>
    (r.builds.length
      ? r.builds.map((b) => `- ${b.name} (id ${b.id})${b.default ? " [default]" : ""}: ${b.machineType}, image ${b.image}${b.repos.length ? `, repos ${b.repos.join(", ")}` : ""}`).join("\n")
      : "No builds: dorks start from the base machine.") +
    (r.mac === undefined
      ? ""
      : r.mac
        ? "\n- mac: a macOS VM with Xcode and simulators, billed per minute (Namespace): dork_create target 'mac', for iOS or macOS work that needs Xcode."
        : "\n- mac: not available (the team has not connected Namespace); Linux workers can still lease an iOS simulator (simulator_lease).") +
    (r.local === undefined
      ? ""
      : r.local
        ? "\n- local: the user's own computer (their Dorks desktop app is connected now): dork_create target 'local'."
        : "\n- local: not available now (no Dorks desktop app of the user's is connected)."),
  build_run: (r) => `Started a ${r.kind} run (${r.runId}) of build ${r.buildId}.`,
  status_set: (r) =>
    r.needsYou ? `Marked as needing the user: "${r.note}". Say what you need in your final answer and end your turn; the next message you get clears it.` : `Status set: "${r.note}".`,
  pr_status: (r) =>
    [
      ...(r.prs.length ? [LIVE] : []),
      ...(r.open ? [`Open PRs in ${r.open.repos.join(", ") || "your crew's repositories"}, and the PRs your crew follows:`] : []),
      ...[...r.prs].sort((a, b) => Number(a.state !== "open") - Number(b.state !== "open") || b.number - a.number).map((p) => `- ${prLiveLine(p)}`),
      ...r.errors.map((e) => `- ${e.ref}: could not read it (${e.error})`),
      ...(r.prs.length || r.errors.length ? [] : [r.open ? "No open PRs, and your crew follows none." : "No PRs named."]),
    ].join("\n"),
  worker_share: (r) => `Mention "${r.title}" inline in your sentence with this link; the user sees its face and title there and can open it:\n\n${r.markdown}`,
  repo_create: (r) => r.message,
  connect: (r) => r.message,
  repo_list: (r) => (r.repos.length ? r.repos.join("\n") : r.login ? "No matching repositories." : "GitHub is not connected."),
};

/** The text an agent reads for a result (also sent as `structuredContent` to external clients). */
export const renderCrew = (r: CrewResult, now = Date.now()): string => (RENDER[r.tool] as (r: CrewResult, now: number) => string)(r, now);
