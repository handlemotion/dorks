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

export type Chapter = {
  id: string;
  title: string;
  body: string;
  /** The wait before each beat after the first, in ms; the chapter has `beats.length + 1` beats. */
  beats: number[];
  /** What the camera frames at each beat (the last holds for later beats); `compact` on narrow screens. */
  focus: Focus[];
  compact?: Focus[];
};

export const APP = { width: 1440, height: 900 };
// The whole app from its top-left corner, running off the right and the bottom on most screens.
const ALL: Focus = { x: -40, y: -40, w: 1300, h: 1000 };
const CHAT: Focus = { x: 280, y: 0, w: 560, h: 900 };

export const CHAPTERS: Chapter[] = [
  {
    id: "ask",
    title: "Ask for a change",
    body: "Say what you want in plain words. An agent picks it up in its own machine, with your repo checked out.",
    beats: [1500, 1100],
    focus: [ALL],
    compact: [CHAT],
  },
  {
    id: "harness",
    title: "A harness that shows its work",
    body: "Every command and edit lands in Progress. The agent isn’t done when the code is written: only when it’s tested and shipped.",
    beats: [1300, 1300, 1200],
    focus: [{ x: 280, y: 0, w: 1160, h: 620 }],
    compact: [CHAT, { x: 840, y: 0, w: 600, h: 620 }],
  },
  {
    id: "machine",
    title: "Your machine, your accounts",
    body: "Each chat runs on a machine built from your repos and services, in your own cloud, on the Claude or ChatGPT plan you already pay for.",
    beats: [1500],
    focus: [{ x: 280, y: 420, w: 580, h: 480 }],
    compact: [{ x: 280, y: 440, w: 560, h: 460 }],
  },
  {
    id: "servers",
    title: "Tested on running servers",
    body: "It starts your app and uses it. Then it replays real traffic from a scrubbed copy of production against main and its change.",
    beats: [1100, 1300, 1000, 1000, 1000],
    focus: [
      { x: 840, y: 0, w: 600, h: 620 },
      { x: 840, y: 0, w: 600, h: 620 },
      { x: 280, y: 300, w: 560, h: 600 },
    ],
    compact: [
      { x: 840, y: 0, w: 600, h: 620 },
      { x: 840, y: 0, w: 600, h: 620 },
      { x: 280, y: 330, w: 560, h: 570 },
    ],
  },
  {
    id: "pr",
    title: "It owns the pull request",
    body: "CI failures, review comments and conflicts come back to the agent, and it fixes them without being asked.",
    beats: [1400, 1300, 1400],
    focus: [{ x: 280, y: 0, w: 1160, h: 900 }],
    compact: [
      { x: 840, y: 0, w: 600, h: 600 },
      { x: 280, y: 330, w: 560, h: 570 },
    ],
  },
  {
    id: "ship",
    title: "Followed to production",
    body: "After the merge it watches the deploy, then checks the change on the live site and tells you what it saw.",
    beats: [1300, 1300, 1300],
    focus: [{ x: 280, y: 330, w: 560, h: 570 }],
  },
  {
    id: "dorks",
    title: "Dorks talk to each other",
    body: "One dork can ask another for what it needs and hand work across repos, machines and teams.",
    beats: [1600],
    focus: [{ x: 0, y: 180, w: 840, h: 720 }],
    compact: [{ x: 280, y: 330, w: 560, h: 570 }],
  },
  {
    id: "team",
    title: "One chat for the whole team",
    body: "Teammates join the same chat, talk to the agent and to each other, and see who started what.",
    beats: [1100, 1300],
    focus: [{ x: 280, y: 0, w: 560, h: 900 }],
  },
  {
    id: "automations",
    title: "Work that starts itself",
    body: "Automations open chats on a schedule or an event: triage new errors every morning, update dependencies every Monday.",
    beats: [1200, 1000],
    focus: [{ x: 0, y: 0, w: 520, h: 560 }],
    compact: [{ x: 0, y: 0, w: 300, h: 560 }],
  },
  {
    id: "end",
    title: "That’s Dorks",
    body: "One chat, from the ask to production. Bring your repos, your cloud and your agents.",
    beats: [],
    focus: [ALL],
    compact: [CHAT],
  },
];
