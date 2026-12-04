/**
 * The walkthrough's script: which chapter the visitor is on and how far its beats have played. Everything the app replica draws is a
 * function of this. The story only plays forward: scrolling on plays every beat up to the chapter in view (quickly for the ones
 * skipped), and scrolling back leaves the app as it is.
 */
export type Scene = {
  /** How far the story has played: chapter and beat. It only moves forward, so what the app shows never goes back in time. */
  ch: number;
  beat: number;
  /** The chapter the visitor is reading, which may be behind `ch` after scrolling back. */
  view: number;
};

/** The part of the app a chapter is about. Its copy sits beside that part: above the chat, right of the details, left of the sidebar. */
export type Section = "chat" | "details" | "sidebar" | "end";

export type Chapter = {
  id: string;
  section: Section;
  title: string;
  body: string;
  /** A second, smaller line under the body. */
  note?: string;
  /** The wait before each beat after the first, in ms; the chapter has `beats.length + 1` beats. */
  beats: number[];
};

export const APP = { width: 1440, height: 900 };

export const CHAPTERS = [
  {
    id: "ask",
    section: "chat",
    title: "Cloud-first",
    body: "Dorks runs on your Mac too, but it’s built for the cloud. Bring your own machines from Boat or Daytona.",
    beats: [1700, 1300],
  },
  {
    id: "machine",
    section: "chat",
    title: "Bring your own everything",
    body: "Power your flock with the Claude, ChatGPT, Devin, Antigravity or OpenCode subscriptions you already pay for. Agents from different harnesses work on the same task together.",
    beats: [1800],
  },
  {
    id: "team",
    section: "chat",
    title: "Everyone is here!",
    body: "Dorks is multiplayer. Your team follows tasks together, prompts the same agents and pushes to prod together, especially on a Friday.",
    beats: [1300, 1400],
  },
  {
    id: "harness",
    section: "details",
    title: "Suppress the yap",
    body: "Dorks keep their messages short and still tell you everything that matters, with every step in Progress if you want it. You read less and still feel “absolutely right”.",
    beats: [1500, 1400, 1500],
  },
  {
    id: "servers",
    section: "details",
    title: "“Does it work though?”",
    body: "“Idk, let me try.” Dorks try their changes on running servers before calling them done. On the Team plan they also get a production-like environment to check against.",
    beats: [1300, 1500, 1100, 1100, 1100],
  },
  {
    id: "pr",
    section: "details",
    title: "What the other harnesses should’ve been",
    body: "Dorks runs each agent’s own CLI and tells it when a PR merges, gets a review, hits a conflict or fails CI, so the agent handles “this PR has conflicts again” and you don’t.",
    beats: [1500, 1500, 1500],
  },
  {
    id: "ship",
    section: "sidebar",
    title: "Ummm, ackshually",
    body: "Give a nerd an outcome. It runs several agents to build it, ship it and check it on production, end to end.",
    beats: [1400, 1400, 1400],
  },
  {
    id: "dorks",
    section: "sidebar",
    title: "Dork to dork",
    body: "Agents coordinate their changes, resolve conflicts and agree on an approach between themselves, without you carrying messages.",
    beats: [1500, 1500],
  },
  {
    id: "automations",
    section: "sidebar",
    title: "Automate your way to ease",
    body: "Automations hand dorks your triage, on-call alerts and the habits that keep your work moving.",
    beats: [1300, 1100],
  },
  {
    id: "end",
    section: "end",
    title: "Why Dorks?",
    body: "It takes the best of every other ADE. If you’ve worked with Devin, Capy, Claude Code or Conductor, you’ll love Dorks.",
    note: "Not quite your style? Fork it and make it your own.",
    beats: [],
  },
] as const satisfies readonly Chapter[];

export type ChapterId = (typeof CHAPTERS)[number]["id"];

/** The position of chapter `id` in the walk. */
export function chapterAt(id: ChapterId): number {
  return CHAPTERS.findIndex((c) => c.id === id);
}

/** True once chapter `c` has reached beat `b` (and for every later chapter). */
export function at(s: Scene, c: ChapterId, b = 0): boolean {
  const i = chapterAt(c);
  return s.ch > i || (s.ch === i && s.beat >= b);
}

/** True while chapter `c` is both playing and being read: for what only shows during it (typing, an open menu). */
export function on(s: Scene, c: ChapterId): boolean {
  const i = chapterAt(c);
  return s.ch === i && s.view === i;
}

/** True while the visitor is reading chapter `c`, whether or not the story has moved past it. */
export function viewing(s: Scene, c: ChapterId): boolean {
  return s.view === chapterAt(c);
}
