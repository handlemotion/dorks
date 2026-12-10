import { describe, expect, it } from "vite-plus/test";
import { colourIndex, seedWithFace } from "./approvals.ts";
import { foldHistory } from "./client/fold.ts";
import { faceTraits, PALETTE_NAMES } from "./face.ts";

describe("a dork's own face", () => {
  it("reads colours by name, palette or a plain colour word", () => {
    expect(colourIndex("Mint")).toBe(PALETTE_NAMES.indexOf("Mint"));
    expect(colourIndex(" lilac ")).toBe(PALETTE_NAMES.indexOf("Iris"));
    expect(colourIndex("green")).toBe(PALETTE_NAMES.indexOf("Mint"));
    expect(colourIndex("beige")).toBeUndefined();
  });
  it("finds a new seed with the traits asked for, never the current one", () => {
    for (let palette = 0; palette < PALETTE_NAMES.length; palette++) {
      const seed = seedWithFace("abc-123", { palette, glasses: "round" })!;
      expect(seed).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(faceTraits(seed)).toMatchObject({ palette, glasses: "round" });
    }
    const first = seedWithFace("abc", {})!;
    expect(seedWithFace("abc", {}, first)).not.toBe(first);
  });
});

describe("approval cards in the thread", () => {
  it("shows a request as pending, then as the owner answered it", () => {
    const base = { dorkId: "d", ts: 1 };
    const asked = foldHistory([{ ...base, seq: 1, type: "approval_request", requestId: "r1", kind: "model", title: "Switch to Sonnet 4.6", reason: "You asked." }]);
    expect(asked.blocks.at(-1)).toMatchObject({ kind: "approval", requestId: "r1", request: "model", status: "pending" });
    const answered = foldHistory([
      { ...base, seq: 1, type: "approval_request", requestId: "r1", kind: "model", title: "Switch to Sonnet 4.6" },
      { ...base, seq: 2, type: "approval_decision", requestId: "r1", status: "always" },
    ]);
    expect(answered.blocks.at(-1)).toMatchObject({ kind: "approval", status: "always" });
  });
});
