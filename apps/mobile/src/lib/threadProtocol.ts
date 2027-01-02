import type { CloudOrg, Dork } from "@dorks/client";
import type { AgentModelChoice, ClientEvent, ShipView } from "@dorks/shared";

/** The native host and WebView use the same URL for the first page (matches desktop's 160 so streaming deltas and tool calls leave enough visible turns in one read). */
export const INITIAL_THREAD_PAGE_SIZE = 160;

/** Messages between the bundled thread document and its native host. The workspace bearer token stays in the host. */
export type ThreadConfig = {
  channel: string;
  org?: CloudOrg;
  user?: { id: string; name: string; email: string };
  session: string;
  /** The session's row from the host's list, shown until the thread's own read of it lands. */
  dork?: Dork;
  /** The session's newest page as the app last read it (threadPages): shown at once, then replaced by the thread's own read. */
  page?: ThreadPage;
  /** Optimistic initial user messages created natively before the sandbox echoes them into the events stream. */
  pending?: string[];
  baseUrl: string;
  realtimeUrl?: string;
  presence?: boolean;
  appearance: "light" | "dark";
  /** How far the content keeps clear of the native chrome floating over the thread (the bar at the top, the composer at the bottom). */
  insets?: ThreadInsets;
  /** When mounted inside the Right Panel, open straight to this details panel (never showing the chat transcript). */
  initialPanel?: string;
  /** Background surface for the thread document: "gradient" (default full-screen tab) or "solid" (modal sheet). */
  surface?: "gradient" | "solid";
};

/** A chat's newest events, kept on the phone from an earlier visit. */
export type ThreadPage = { events: ClientEvent[] };

/** Points the thread's content keeps clear of the native chrome at each edge; it still scrolls under it. */
export type ThreadInsets = { top: number; bottom: number; edgeBottom?: number };

/** One image the thread hands to the native viewer: the full image, its smaller copy and its pixel size when known. */
export type ThreadImage = { src: string; thumb?: string; alt: string; width?: number; height?: number };
/** A box on screen, in the thread document's CSS pixels (the phone's points). */
export type ThreadRect = { x: number; y: number; width: number; height: number };

export type ThreadRequest =
  | { kind: "ready" }
  /** A chunk of the thread's code that is not in its document (prepare-thread's threadModules.js): the host answers through `__dorksModule`. */
  | { kind: "module"; name: string }
  | { kind: "session"; id: string | null }
  | { kind: "external"; url: string }
  | { kind: "cancel"; id: number }
  /** Open the native viewer at `index`, growing from `origin` (the tapped thumbnail) with `preview` (its pixels, a data URL) until the full image loads. */
  | { kind: "images"; images: ThreadImage[]; index: number; origin?: ThreadRect; preview?: string }
  /** Download a file a dork shared (its id) and open the share sheet with it, saved as `name`. Answered by `file`. */
  | { kind: "file"; file: string; name: string }
  | { kind: "fetch"; id: number; url: string; method: string; headers: Record<string, string>; body?: string; binary?: boolean }
  /** What the native composer offers for the chat the thread shows; null while the thread shows no chat to send to. */
  | { kind: "composer"; state: ThreadComposerState | null }
  /**
   * The draft as the thread wrote it (Chat details' "Ask for…", a queued message taken back, a refused message put back). `initial`:
   * the chat's saved draft as the chat opens; when it is empty, the native field keeps what was typed while the thread loaded.
   */
  | { kind: "draft"; session: string; text: string; initial?: boolean }
  /** The answer to a `send`: false when the thread did not send it (it says why in the composer's error and puts the text back). */
  | { kind: "sent"; id: number; ok: boolean }
  /** Puts the cursor in the native field (a reply was attached). */
  | { kind: "focusComposer" }
  /** The transcript was dragged down: the keyboard goes, as a native list's interactive dismissal does. */
  | { kind: "dismissKeyboard" }
  /** A Taptic Engine tap from the web thread (pull-to-refresh, copy, like/dislike, reply). */
  | { kind: "haptic"; style?: "light" | "medium" | "selection" | "success" }
  /** The chat's transcript is more than about a screen from its end (`away`), or back near it: the app's scroll-to-end button shows or hides. */
  | { kind: "scroll"; session: string; away: boolean }
  /**
   * A message's focus menu (a long press) opened or closed. Opening plays the haptic; while it is open the app's bar and composer fade
   * out, so the thread's blur and dim cover the whole screen.
   */
  | { kind: "messageMenu"; open: boolean }
  /** Which details panel is open in the thread (null when showing the chat transcript itself). */
  | { kind: "panel"; session: string; key: string | null; title?: string }
  /** Open the native shipping checks sheet over the thread and composer (or refresh its live state if already open). */
  | { kind: "ship"; ship: ShipView; updateOnly?: boolean }
  /** The thread has real transcript content for `session`: drop any optimistic initial pending message cached on disk. */
  | { kind: "pendingCleared"; session: string };

export type ThreadResponse =
  | { kind: "head"; id: number; status: number; contentType?: string }
  | { kind: "chunk"; id: number; text: string; binary?: boolean }
  | { kind: "end"; id: number }
  | { kind: "error"; id: number }
  /** Show this chat; `dork`: its row from the list; `page`: its newest events; `pending`: optimistic initial messages. */
  | { kind: "session"; id: string; dork?: Dork; page?: ThreadPage; pending?: string[] }
  | { kind: "appearance"; value: ThreadConfig["appearance"] }
  /** The floating chrome changed size (the composer grew). */
  | { kind: "insets"; value: ThreadInsets }
  /**
   * The keyboard starts to move, once per change: its height over the screen's bottom edge, how much higher the composer rides
   * (`lift`, which the transcripts' bottom room grows by), and its duration in ms. The web view itself is never resized.
   */
  | { kind: "keyboard"; height: number; lift: number; duration: number }
  /** The app's scroll-to-end button: the chat's transcript goes to its end. */
  | { kind: "scrollToEnd"; session: string }
  | { kind: "active"; value: boolean }
  /** The native viewer covers the thread (the tapped thumbnail hides under it) or has finished closing. */
  | { kind: "images"; open: boolean }
  /** The shared file is on the phone and its share sheet opens, or why it could not be downloaded. */
  | { kind: "file"; file: string; error?: string }
  /** The chat's New tab button, on the native top rail: the thread opens a New tab, as the tab row's + does on desktop. */
  | { kind: "newTab" }
  /** Selects a details panel from the native right-panel button menu (null returns to the chat transcript). */
  | { kind: "selectPanel"; key: string | null }
  /** The native field changed: the thread's copy of the chat's draft follows it. */
  | { kind: "draft"; text: string }
  /** Send the composer's message (or queue it behind the running turn): its text and its images. Answered by `sent`. */
  | { kind: "send"; id: number; text: string; images: ThreadAttachment[]; queue?: boolean }
  /** How the upload of an image sent while it uploaded (its `key`) went: its id, or none when it failed. */
  | { kind: "uploaded"; key: string; id?: string }
  | { kind: "stop" }
  /** A model (and its effort) picked from the native model menu; `model` is "" for the agent's own default. */
  | { kind: "model"; model: string; effort?: string };

/**
 * An image attached in the native composer: uploaded (the id the message's markdown names), or still uploading, with its bytes (a data
 * URL) for the thread to show until `uploaded` names its id.
 */
export type ThreadAttachment = { id: string; name: string } | { key: string; name: string; preview: string };

/** A running chat's model menu, as the thread knows it: the agent's own list and the session's choice (absent: the agent's default). */
export type ThreadModel = {
  provider: string;
  choices: AgentModelChoice[];
  model?: string;
  effort?: string;
  /** What the agent confirmed it runs. */
  active?: { model?: string; effort?: string };
};

export type ThreadComposerState = {
  /** The chat it sends to; the host takes it only for its own. */
  session: string;
  /** The chat is the thread's open tab (Chat details' other tabs cover it). */
  visible: boolean;
  /** Nothing can be sent (an archived chat). */
  disabled: boolean;
  placeholder: string;
  error?: string;
  /** A turn is running or about to start: Send steers it, and a long press queues the message instead. */
  busy: boolean;
  /** The agent is working and can be stopped. */
  stop: boolean;
  /** A message can go without text: an attached reply carries its own note. */
  sendEmpty: boolean;
  model?: ThreadModel;
};
