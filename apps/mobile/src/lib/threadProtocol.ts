import type { CloudOrg } from "@dorks/client";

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

export type ThreadRequest =
  | { kind: "ready" }
  | { kind: "session"; id: string | null }
  | { kind: "external"; url: string }
  | { kind: "dictation"; action: "start" | "stop" | "cancel" }
  | { kind: "cancel"; id: number }
  | { kind: "fetch"; id: number; url: string; method: string; headers: Record<string, string>; body?: string; binary?: boolean };

export type ThreadResponse =
  | { kind: "head"; id: number; status: number; contentType?: string }
  | { kind: "chunk"; id: number; text: string; binary?: boolean }
  | { kind: "end"; id: number }
  | { kind: "error"; id: number }
  | { kind: "session"; id: string }
  | { kind: "appearance"; value: ThreadConfig["appearance"] }
  | { kind: "dictation"; active?: boolean; text?: string; error?: string }
  | { kind: "active"; value: boolean };
