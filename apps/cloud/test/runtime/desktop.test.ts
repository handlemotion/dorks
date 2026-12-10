// The Computer tab's live view (src/runtime/desktop.ts): a stream URL from the box's provider, only while the worker is awake, and the
// errors the tab shows otherwise.
import { describe, expect, it } from "vite-plus/test";
import { BoxNotFoundError, type BoxProvider } from "../../src/runtime/core";
import { DesktopError, desktopUrl, type DesktopRow } from "../../src/runtime/desktop";

const awake: DesktopRow = { id: "s1", org_id: "o1", state: "idle", archived: 0, box_id: "bx_1", provider: "claude", box_provider: "cloud" };
const env = {} as never;

function boat(answer: () => Promise<string>) {
  const asked: unknown[] = [];
  const made: unknown[] = [];
  const box = { desktopUrl: (id: string, o: unknown) => (asked.push([id, o]), answer()) } as unknown as BoxProvider;
  return { asked, made, boxFor: async (p: unknown) => (made.push(p), box) };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: DesktopError) => [e.status, e.code],
  );

describe("desktopUrl", () => {
  it("mints a URL on the Boat account that made the box, with the theme asked for", async () => {
    const b = boat(async () => "https://x.on.boat.dev/d?overlay=0#t");
    expect(await desktopUrl(env, awake, { theme: "dark" }, b.boxFor)).toBe("https://x.on.boat.dev/d?overlay=0#t");
    expect(b.made).toEqual(["cloud"]);
    expect(b.asked).toEqual([["bx_1", { theme: "dark" }]]);
  });

  it("never wakes a worker: asleep, archived, a pi dork or a local worker answer without asking Boat", async () => {
    const b = boat(async () => "https://x");
    expect(await code(desktopUrl(env, { ...awake, state: "sleeping" }, { theme: "light" }, b.boxFor))).toEqual([409, "sleeping"]);
    expect(await code(desktopUrl(env, { ...awake, box_id: null }, { theme: "light" }, b.boxFor))).toEqual([409, "sleeping"]);
    expect(await code(desktopUrl(env, { ...awake, archived: 1 }, { theme: "light" }, b.boxFor))).toEqual([409, "archived"]);
    expect(await code(desktopUrl(env, { ...awake, provider: "pi" }, { theme: "light" }, b.boxFor))).toEqual([409, "not_configured"]);
    expect(await code(desktopUrl(env, { ...awake, box_id: "mac:m1:00000000-0000-0000-0000-000000000000" }, { theme: "light" }, b.boxFor))).toEqual([409, "not_configured"]);
    expect(b.made).toEqual([]);
  });

  it("says asleep for a box that is gone, try again while the stream starts, and failed otherwise", async () => {
    expect(await code(desktopUrl(env, awake, { theme: "light" }, boat(() => Promise.reject(new BoxNotFoundError("gone"))).boxFor))).toEqual([409, "sleeping"]);
    expect(await code(desktopUrl(env, awake, { theme: "light" }, boat(() => Promise.reject(Object.assign(new Error("starting"), { code: "provisioning" }))).boxFor))).toEqual([503, "timeout"]);
    expect(await code(desktopUrl(env, awake, { theme: "light" }, boat(() => Promise.reject(new Error("boom"))).boxFor))).toEqual([502, "failed"]);
  });
});
