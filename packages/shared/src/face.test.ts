import { describe, expect, it } from "vite-plus/test";
import {
  BARE_FACE_SCALE,
  FACE_ASLEEP_COLOURS,
  FACE_MIN_LINE_PX,
  FACE_COLOURS,
  FACE_DARK_INK,
  FACE_ERROR_COLOURS,
  faceCode,
  faceDrawing,
  facePalette,
  faceTraits,
  PALETTE_CODES,
  parseFaceCode,
  sentBubble,
} from "./face.ts";

/** The codes the web drew for these ids before the face moved here (apps/web /#/dev/faces). */
const BEFORE: Record<string, string> = {
  "agent-0": "M-231-H",
  "agent-1": "V-032-O",
  "agent-2": "V-021-D",
  "agent-3": "S-122-F",
  "agent-4": "I-221-F",
  "agent-5": "I-113-O",
  "agent-6": "I-232-C",
  "agent-7": "S-222-H",
};

describe("face traits", () => {
  it("gives each id the face it had on the web", () => {
    for (const [seed, code] of Object.entries(BEFORE)) expect(faceCode(faceTraits(seed))).toBe(code);
  });

  it("picks the palette the web's facePalette picked", () => {
    expect(Array.from({ length: 12 }, (_, i) => facePalette(`dork-${i}`))).toEqual([5, 1, 1, 1, 4, 0, 4, 5, 3, 5, 1, 3]);
    for (const [seed, code] of Object.entries(BEFORE)) expect(PALETTE_CODES[facePalette(seed)]).toBe(code[0]);
  });

  it("tints sent bubbles with the palette's deep shade", () => {
    expect(sentBubble("agent-3")).toBe(FACE_COLOURS[2]!.sent);
    expect(sentBubble("agent-1")).toBe("#4c259e");
  });

  it("reads back every face it writes", () => {
    for (let i = 0; i < 200; i++) expect(parseFaceCode(faceCode(faceTraits(`dork-${i}`)))).toEqual(faceTraits(`dork-${i}`));
  });
});

describe("faceDrawing", () => {
  it("is deterministic", () => {
    expect(faceDrawing({ state: "awake", seed: "agent-5" })).toEqual(faceDrawing({ state: "awake", seed: "agent-5" }));
  });

  it("draws a code's face: S-012-H has no glasses, two open eyes and a smile line", () => {
    const d = faceDrawing({ state: "awake", traits: parseFaceCode("S-012-H") });
    expect(d.palette).toBe(FACE_COLOURS[2]);
    expect(d.lenses).toEqual([]);
    expect(d.closedEyes).toEqual([]);
    expect(d.openEyes).toHaveLength(2);
    expect(d.mouth.fill).toBeUndefined();
    expect(d.mouth.d).toMatch(/^M[\d. ]+(L[\d. ]+)+$/);
    expect(d).toMatchSnapshot();
  });

  it("draws lenses and a filled grin: I-122-D", () => {
    const d = faceDrawing({ state: "awake", traits: parseFaceCode("I-122-D") });
    expect(d.lenses).toHaveLength(3);
    expect(d.lenses[0]).toMatch(/Z$/);
    expect(d.lenses[2]).not.toMatch(/Z$/);
    expect(d.mouth.fill).toBe(FACE_DARK_INK);
    expect(d).toMatchSnapshot();
  });

  it("wears the asleep grey awake with tone grey, in any mood, and stays red on error", () => {
    const sad = faceDrawing({ state: "awake", mood: "sad", tone: "grey" });
    expect(sad.palette).toBe(FACE_ASLEEP_COLOURS);
    expect(sad.mood).toBe("sad");
    expect(sad.openEyes).toHaveLength(2);
    expect(faceDrawing({ state: "error", tone: "grey" }).palette).toBe(FACE_ERROR_COLOURS);
  });

  it("sleeps grey with closed eyes, and turns red on error", () => {
    const asleep = faceDrawing({ state: "asleep", seed: "agent-0" });
    expect(asleep.palette).toBe(FACE_ASLEEP_COLOURS);
    expect(asleep.openEyes).toEqual([]);
    expect(asleep.closedEyes).toHaveLength(2);
    expect(asleep.line).toBe(FACE_DARK_INK);
    expect(faceDrawing({ state: "error", seed: "agent-0" }).palette).toBe(FACE_ERROR_COLOURS);
    expect(faceDrawing({ state: "working", seed: "agent-0" }).moving).toBe(true);
    expect(asleep).toMatchSnapshot();
  });

  it("fits a bare face to its box in currentColor", () => {
    const d = faceDrawing({ state: "awake", seed: "agent-0", fill: "none", size: 24 });
    expect(d.line).toBe("currentColor");
    expect(d.fit?.scale).toBeGreaterThan(1);
  });

  it("draws a bare face's lines at linePx on screen when asked (a sidebar row's, as thin as its icons)", () => {
    const px = (d: ReturnType<typeof faceDrawing>, size: number) => (d.stroke * (d.fit?.scale ?? 1) * size) / 100;
    for (const code of ["S-012-H", "V-122-F"]) expect(px(faceDrawing({ state: "awake", traits: parseFaceCode(code), fill: "none", size: 16, linePx: 1 }), 16)).toBeCloseTo(1);
  });

  it("draws every line one width on screen, at least FACE_MIN_LINE_PX bare, at any size", () => {
    const px = (d: ReturnType<typeof faceDrawing>, size: number) => (d.stroke * (d.fit?.scale ?? 1) * size) / 100;
    for (const code of ["S-012-H", "V-122-F", "L-232-C", "C-023-O"]) {
      for (const size of [16, 24, 32, 64]) {
        const bare = faceDrawing({ state: "awake", traits: parseFaceCode(code), fill: "none", size });
        expect(px(bare, size)).toBeGreaterThanOrEqual(FACE_MIN_LINE_PX - 1e-9);
        // Bare faces of every shape draw the same width at one size, and the ball's is the bare one over BARE_FACE_SCALE.
        expect(px(bare, size)).toBeCloseTo(px(faceDrawing({ state: "awake", traits: parseFaceCode("S-012-H"), fill: "none", size }), size));
        expect(px(faceDrawing({ state: "awake", traits: parseFaceCode(code), size }), size) * BARE_FACE_SCALE).toBeCloseTo(px(bare, size));
      }
    }
  });
});
