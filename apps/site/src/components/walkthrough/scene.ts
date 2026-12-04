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
  /** The wait before each beat after the first, in ms; the chapter has `beats.length + 1` beats. */
  beats: number[];
};

export const APP = { width: 1440, height: 900 };

export const CHAPTERS = [
  {
    id: "ask",
    section: "chat",
    title: "Every chat gets a machine",
    body: "Each chat runs on its own machine with your repo checked out, so agents never share a working copy and your laptop stays free.",
    beats: [1700, 1300],
  },
  {
    id: "machine",
    section: "chat",
    title: "Bring your own everything",
    body: "Machines run in your AWS account, on Daytona or on your Mac. Agents use the Claude or ChatGPT plan you already pay for.",
    beats: [1800],
  },
  {
    id: "team",
    section: "chat",
    title: "The team in one chat",
    body: "Teammates drop into a running chat and talk to the agent or to each other, and everyone sees who started what.",
    beats: [1300, 1400],
  },
  {
    id: "harness",
    section: "details",
    title: "Done means shipped",
    body: "The agent keeps going after the code compiles: tests, review, deploy. Every command it runs and every file it edits shows up in Progress.",
    beats: [1500, 1400, 1500],
  },
  {
    id: "servers",
    section: "details",
    title: "It tries the change first",
    body: "The agent starts web and api, opens the page and searches it. Then it replays 600 requests from a scrubbed copy of production against main and its branch.",
    beats: [1300, 1500, 1100, 1100, 1100],
  },
  {
    id: "pr",
    section: "details",
    title: "The pull request is its job",
    body: "When CI fails or a reviewer leaves a comment, the agent hears about it and pushes the fix on its own.",
    beats: [1500, 1500, 1500],
  },
  {
    id: "ship",
    section: "sidebar",
    title: "Checked again after the merge",
    body: "It watches the deploy, then searches 48k invoices on the live site and reads Sentry before it calls the job done.",
    beats: [1400, 1400, 1400],
  },
  {
    id: "dorks",
    section: "sidebar",
    title: "Dorks message each other",
    body: "The api dork tells this one its endpoint now pages by cursor. Agents in different repos sort it out without you passing notes.",
    beats: [1500, 1500],
  },
  {
    id: "automations",
    section: "sidebar",
    title: "Chats that start themselves",
    body: "An automation opens a chat on a schedule or an event, like triaging new Sentry errors each morning or updating dependencies on Mondays.",
    beats: [1300, 1100],
  },
  {
    id: "end",
    section: "end",
    title: "That's Dorks",
    body: "One chat from the request to production, on your cloud, your models and your repos.",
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
