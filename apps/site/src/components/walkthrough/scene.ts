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
    title: "Ask for a change",
    body: "Say what you want in plain words. An agent picks it up in its own machine, with your repo checked out.",
    beats: [1700, 1300],
    shots: [".wt-composer", "[data-wt=ask]", "[data-wt=ask], [data-wt=first], .wt-status"],
  },
  {
    id: "harness",
    title: "A harness that shows its work",
    body: "Every command and edit lands in Progress. The agent isn’t done when the code is written: only when it’s tested and shipped.",
    beats: [1500, 1400, 1500],
    shots: [".wt-progress-head, .wt-pstep", "[data-wt=ilike]", "[data-wt=tool2], .wt-status", ".wt-progress-detail"],
  },
  {
    id: "machine",
    title: "Your machine, your accounts",
    body: "Each chat runs on a machine built from your repos and services, in your own cloud, on the Claude or ChatGPT plan you already pay for.",
    beats: [1800],
    shots: [".wt-menu--env, .wt-composer-row", ".wt-menu--model, .wt-composer-row"],
  },
  {
    id: "servers",
    title: "Tested on running servers",
    body: "It starts your app and uses it. Then it replays real traffic from a scrubbed copy of production against main and its change.",
    beats: [1300, 1500, 1100, 1100, 1100],
    shots: [".wt-preview", ".wt-page-search, .wt-page-table", "[data-wt=verify]", "[data-wt=verify]", "[data-wt=verify]", "[data-wt=verify], .wt-status"],
  },
  {
    id: "pr",
    title: "It owns the pull request",
    body: "CI failures, review comments and conflicts come back to the agent, and it fixes them without being asked.",
    beats: [1500, 1500, 1500],
    shots: [".wt-pr-head, .wt-pr-tabs", "[data-wt=ci], .wt-status", "[data-wt=fix], .wt-checks", ".wt-review, .wt-pr-tabs"],
  },
  {
    id: "ship",
    title: "Followed to production",
    body: "After the merge it watches the deploy, then checks the change on the live site and tells you what it saw.",
    beats: [1400, 1400, 1400],
    shots: ["[data-wt=merged], [data-wt=ship]", "[data-wt=ship]", "[data-wt=ship]", "[data-wt=ship], .wt-status"],
  },
  {
    id: "dorks",
    title: "Dorks talk to each other",
    body: "One dork can ask another for what it needs and hand work across repos, machines and teams.",
    beats: [1500, 1500],
    shots: [".wt-strip, [data-wt=api-row]", "[data-wt=peer]", "[data-wt=peer], [data-wt=reply]"],
  },
  {
    id: "team",
    title: "One chat for the whole team",
    body: "Teammates join the same chat, talk to the agent and to each other, and see who started what.",
    beats: [1300, 1400],
    shots: [".wt-header", "[data-wt=sam]", "[data-wt=sam], [data-wt=sam-reply]"],
  },
  {
    id: "automations",
    title: "Work that starts itself",
    body: "Automations open chats on a schedule or an event: triage new errors every morning, update dependencies every Monday.",
    beats: [1300, 1100],
    shots: [".wt-auto, [data-wt=selected-row]", ".wt-auto, [data-wt=selected-row]"],
  },
  {
    id: "end",
    title: "That’s Dorks",
    body: "One chat, from the ask to production. Bring your repos, your cloud and your agents.",
    beats: [],
    shots: [ALL],
  },
];
