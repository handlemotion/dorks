/**
 * The walkthrough's script: which chapter the visitor is on and how far its beats have played. Everything the app replica draws is a
 * function of this, so scrolling back shows a chapter's end state and scrolling on plays the next one from its start.
 */
export type Scene = { ch: number; beat: number };

/** True once chapter `c` has reached beat `b` (and for every later chapter). */
export function at(s: Scene, c: number, b = 0): boolean {
  return s.ch > c || (s.ch === c && s.beat >= b);
}

/** A region of the 1440 × 900 app, in app pixels, for the camera to frame. */
export type Focus = { x: number; y: number; w: number; h: number };

/**
 * What the camera frames at a beat: the elements a CSS selector matches in the replica (their union, with a margin), or a fixed region.
 * One or two things at a time, so each beat is close on what just changed.
 */
export type Shot = string | Focus;

export type Chapter = {
  id: string;
  title: string;
  body: string;
  /** The wait before each beat after the first, in ms; the chapter has `beats.length + 1` beats. */
  beats: number[];
  /** What the camera frames at each beat (the last holds for later beats). */
  shots: Shot[];
};

export const APP = { width: 1440, height: 900 };
/** The whole app, with a little air around it. */
export const ALL: Focus = { x: -40, y: -40, w: 1520, h: 980 };

export const CHAPTERS: Chapter[] = [
  {
    id: "ask",
    title: "Every chat gets a machine",
    body: "Each chat runs on its own machine with your repo checked out, so agents never share a working copy and your laptop stays free.",
    beats: [1700, 1300],
    shots: [".wt-composer", "[data-wt=ask]", "[data-wt=ask], [data-wt=first], .wt-status"],
  },
  {
    id: "harness",
    title: "Done means shipped",
    body: "The agent keeps going after the code compiles: tests, review, deploy. Every command it runs and every file it edits shows up in Progress.",
    beats: [1500, 1400, 1500],
    shots: [".wt-progress-head, .wt-pstep", "[data-wt=ilike]", "[data-wt=tool2], .wt-status", ".wt-progress-detail"],
  },
  {
    id: "machine",
    title: "Bring your own everything",
    body: "Machines run in your AWS account, on Daytona or on your Mac. Agents use the Claude or ChatGPT plan you already pay for.",
    beats: [1800],
    shots: [".wt-menu--env, .wt-composer-row", ".wt-menu--model, .wt-composer-row"],
  },
  {
    id: "servers",
    title: "It tries the change first",
    body: "The agent starts web and api, opens the page and searches it. Then it replays 600 requests from a scrubbed copy of production against main and its branch.",
    beats: [1300, 1500, 1100, 1100, 1100],
    shots: [".wt-preview", ".wt-page-search, .wt-page-table", "[data-wt=verify]", "[data-wt=verify]", "[data-wt=verify]", "[data-wt=verify], .wt-status"],
  },
  {
    id: "pr",
    title: "The pull request is its job",
    body: "When CI fails or a reviewer leaves a comment, the agent hears about it and pushes the fix on its own.",
    beats: [1500, 1500, 1500],
    shots: [".wt-pr-head, .wt-pr-tabs", "[data-wt=ci], .wt-status", "[data-wt=fix], .wt-checks", ".wt-review, .wt-pr-tabs"],
  },
  {
    id: "ship",
    title: "Checked again after the merge",
    body: "It watches the deploy, then searches 48k invoices on the live site and reads Sentry before it calls the job done.",
    beats: [1400, 1400, 1400],
    shots: ["[data-wt=merged], [data-wt=ship]", "[data-wt=ship]", "[data-wt=ship]", "[data-wt=ship], .wt-status"],
  },
  {
    id: "dorks",
    title: "Dorks message each other",
    body: "The api dork tells this one its endpoint now pages by cursor. Agents in different repos sort it out without you passing notes.",
    beats: [1500, 1500],
    shots: [".wt-strip, [data-wt=api-row]", "[data-wt=peer]", "[data-wt=peer], [data-wt=reply]"],
  },
  {
    id: "team",
    title: "The team in one chat",
    body: "Teammates drop into a running chat and talk to the agent or to each other, and the sidebar shows who started what.",
    beats: [1300, 1400],
    shots: [".wt-header", "[data-wt=sam]", "[data-wt=sam], [data-wt=sam-reply]"],
  },
  {
    id: "automations",
    title: "Chats that start themselves",
    body: "An automation opens a chat on a schedule or an event, like triaging new Sentry errors each morning or updating dependencies on Mondays.",
    beats: [1300, 1100],
    shots: [".wt-auto, [data-wt=selected-row]", ".wt-auto, [data-wt=selected-row]"],
  },
  {
    id: "end",
    title: "That's Dorks",
    body: "One chat from the request to production, on your cloud, your models and your repos.",
    beats: [],
    shots: [ALL],
  },
];
