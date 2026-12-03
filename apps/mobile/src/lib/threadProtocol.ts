import type { CloudOrg } from "@dorks/client";

/** The native host and WebView use the same URL for the first page. */
export const INITIAL_THREAD_PAGE_SIZE = 40;

/** Messages between the bundled thread document and its native host. The workspace bearer token stays in the host. */
export type ThreadConfig = {
  channel: string;
  org?: CloudOrg;
  user?: { id: string; name: string; email: string };
  session: string;
  baseUrl: string;
  realtimeUrl?: string;
  presence?: boolean;
  appearance: "light" | "dark";
};

/** One image the thread hands to the native viewer: the full image, its smaller copy and its pixel size when known. */
export type ThreadImage = { src: string; thumb?: string; alt: string; width?: number; height?: number };
/** A box on screen, in the thread document's CSS pixels (the phone's points). */
export type ThreadRect = { x: number; y: number; width: number; height: number };

export type ThreadRequest =
  | { kind: "ready" }
  | { kind: "session"; id: string | null }
  | { kind: "external"; url: string }
  | { kind: "dictation"; action: "start" | "stop" | "cancel" }
  | { kind: "cancel"; id: number }
  /** Open the native viewer at `index`, growing from `origin` (the tapped thumbnail) with `preview` (its pixels, a data URL) until the full image loads. */
  | { kind: "images"; images: ThreadImage[]; index: number; origin?: ThreadRect; preview?: string }
  | { kind: "fetch"; id: number; url: string; method: string; headers: Record<string, string>; body?: string; binary?: boolean };

export type ThreadResponse =
  | { kind: "head"; id: number; status: number; contentType?: string }
  | { kind: "chunk"; id: number; text: string; binary?: boolean }
  | { kind: "end"; id: number }
  | { kind: "error"; id: number }
  | { kind: "session"; id: string }
  | { kind: "appearance"; value: ThreadConfig["appearance"] }
  | { kind: "dictation"; active?: boolean; text?: string; error?: string }
  | { kind: "active"; value: boolean }
  /** The native viewer covers the thread (the tapped thumbnail hides under it) or has finished closing. */
  | { kind: "images"; open: boolean };
