/**
 * A dork's face as data: its colours, traits, code, layout and the geometry that wraps it onto the ball. The web (apps/web
 * DorkFace) and the phone (apps/mobile DorkFace) draw from this; `faceDrawing` gives everything one face needs, already projected.
 *
 * The face is drawn flat in a 100-unit box, then wrapped onto a sphere (`faceSphere`) and turned by its mood (`FACE_MOOD_TURN`).
 */

/** The statuses a face can show (the web's DorkIconState). Only asleep (grey) and error (red) change the face; the rest keep it. */
export type FaceState = "working" | "unread" | "awake" | "asleep" | "attention" | "asking" | "error";

export type FacePaletteColours = {
  /** The orb's fill under the blobs. */
  base: string;
  /** Blobs at the top, left, right and bottom of the orb. */
  top: string;
  left: string;
  right: string;
  bottom: string;
  /** The glow at the orb's edge. */
  rim: string;
  /** Your bubbles in this dork's thread: a deep shade of its colours that holds white text at 10:1 or better. */
  sent: string;
};

/** Identity colours. None is a flat blue or amber, which mean unread and attention. */
export const FACE_COLOURS: readonly FacePaletteColours[] = [
  // Violet: an indigo crown, magenta cheeks, a deep teal chin and a pink rim.
  { base: "#7a3cff", top: "#4b2bff", left: "#f23cff", right: "#f23cff", bottom: "#123c48", rim: "#ff4f9e", sent: "#4c259e" },
  // Mint: bright green under a white glow.
  { base: "#5fe07c", top: "#34c95c", left: "#7fea96", right: "#7fea96", bottom: "#c8fbd2", rim: "#ffffff", sent: "#1e4828" },
  // Sunset: coral into rose with a warm gold chin.
  { base: "#ff6b5a", top: "#ff3d77", left: "#ff9a4d", right: "#ff5fa8", bottom: "#ffd36b", rim: "#ffe2c4", sent: "#7a1d39" },
  // Lagoon: aqua into violet.
  { base: "#36d6e6", top: "#2fb4ff", left: "#6ff2d4", right: "#8f6bff", bottom: "#1d5e8f", rim: "#c9fbff", sent: "#124461" },
  // Lilac: soft lavender with pink cheeks.
  { base: "#b79bff", top: "#8a6bff", left: "#ffb0e4", right: "#ffb0e4", bottom: "#5c3ec9", rim: "#ffffff", sent: "#45357f" },
  // Citrus: lime into emerald.
  { base: "#c4f24a", top: "#ffe14d", left: "#7be86a", right: "#7be86a", bottom: "#14a37a", rim: "#fbffd9", sent: "#094b38" },
];

export const FACE_ERROR_COLOURS: FacePaletteColours = { base: "#ff4d4f", top: "#d9183b", left: "#ff7a6b", right: "#ff7a6b", bottom: "#7a1030", rim: "#ffc2c2", sent: "#7a1030" };
/** Asleep: a plain grey orb, the same for every dork. */
export const FACE_ASLEEP_COLOURS: FacePaletteColours = { base: "#a3a3ab", top: "#8e8e97", left: "#b8b8bf", right: "#b8b8bf", bottom: "#6e6e78", rim: "#dcdce1", sent: "#3a3a42" };

/** The same id always picks the same colours. */
export function faceHash(seed: string | undefined) {
  let h = 2166136261;
  for (const c of seed ?? "") h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  // Mixed so short ids that differ in one letter still land far apart.
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Which of the face colours a dork's id picks. */
export function facePalette(seed: string | undefined) {
  return faceHash(seed) % FACE_COLOURS.length;
}

export const FACE_PALETTES = FACE_COLOURS.length;

/** The fill of your bubbles in a dork's thread: its colour, deep enough for white text. */
export function sentBubble(seed: string | undefined) {
  return FACE_COLOURS[facePalette(seed)]!.sent;
}

/** Lines are near-black, or white on an orb dark enough to hold white at 3:1 (WCAG's ratio for graphics). */
export const FACE_DARK_INK = "#140f22";
export const FACE_LIGHT_INK = "#ffffff";
/** Every line of a face (mouth, lenses and bridge, closed eyes) is one width, FACE_STROKE units of the 100-unit box as the face sits
 * on the ball. Bare, the face is drawn BARE_FACE_SCALE times larger and so is its line, never under FACE_MIN_LINE_PX on screen; on the
 * ball the same floor holds at the ball's scale (FACE_MIN_LINE_PX / BARE_FACE_SCALE), so a 16px face's lines still read there too
 * without its lenses filling in. */
export const FACE_STROKE = 3.4;
export const FACE_MIN_LINE_PX = 1.2;

/** `hex` darkened toward black by `amount` (0 to 1). */
export function shadeHex(hex: string, amount: number) {
  const c = [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - amount)));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** The face's line colour: white where the orb's middle (its base and crown) is dark enough, else near-black. */
export function faceInk(p: FacePaletteColours) {
  const l = Math.max(luminance(p.base), luminance(p.top));
  return 1.05 / (l + 0.05) >= 3 ? FACE_LIGHT_INK : FACE_DARK_INK;
}

/** The face's lines: dark while asleep (the orb fades to grey), the colour asked for, or whichever the orb holds best. */
export function faceLineColor(state: FaceState, p: FacePaletteColours, asked?: "light" | "dark") {
  if (state === "asleep") return FACE_DARK_INK;
  if (asked) return asked === "light" ? FACE_LIGHT_INK : FACE_DARK_INK;
  return faceInk(p);
}

/** How the dork feels: its own choice, apart from its status. The status shows on the orb (motion, grey asleep, red on error) and
 * in the dot beside it (unread, attention). */
export type FaceMood = "happy" | "delighted" | "focused" | "surprised" | "calm" | "sad";

export const FACE_MOODS: FaceMood[] = ["happy", "delighted", "focused", "surprised", "calm", "sad"];

/** The states whose face moves: the agent's turn is running. */
const MOVING: ReadonlySet<FaceState> = new Set(["working"]);

/** Whether the face moves. A worker's face also moves while it asks the owner (`asking`: its turn still runs), as its old mark did. */
export const isFaceMoving = (state: FaceState, bare: boolean) => MOVING.has(state) || (bare && state === "asking");

/** How much of its box a bare face's lines fill (the rest is a margin for the line's width), and the most a small face is scaled up. */
const BARE_FILL = 90;
const BARE_MAX_SCALE = 2.2;
/** A bare face with no ink to measure is drawn this much larger than it sits on the orb. */
export const BARE_FACE_SCALE = 1.45;

/** Where a bare face sits in its box: scaled about `(cx, cy)` by `scale`, then moved so that point is the box's middle. */
export type FaceFit = { scale: number; cx: number; cy: number };

/** What a face's lines cover, in the 100-unit box (`faceInkBox`). */
export type FaceInkBox = { x0: number; x1: number; y0: number; y1: number };

/**
 * A bare face has no orb to give it a size, so its lines are fitted to the box: scaled up until they fill it (to the longer side;
 * never past BARE_MAX_SCALE) and centred on it both ways, whatever its glasses, spacing, mood or turn, and asleep as awake. A row's
 * face then centres on its text, and its left edge is the row's own, with no inset and nothing spilling out of the box.
 */
export function fitBareFace(box: FaceInkBox | undefined): FaceFit {
  if (!box) return { scale: BARE_FACE_SCALE, cx: 50, cy: 46 };
  const [w, h] = [Math.max(box.x1 - box.x0, 1), Math.max(box.y1 - box.y0, 1)];
  return { scale: Math.min(BARE_FILL / w, BARE_FILL / h, BARE_MAX_SCALE), cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2 };
}

/** How the face sits on the orb, in the 100-unit box. */
export type FaceLayout = {
  /** Eye centres and size (an open eye's width and height). */
  eyeX: readonly [number, number];
  eyeY: number;
  eye: readonly [number, number];
  /** Round lenses around the eyes, or none. */
  lens?: number;
  /** The smile is an arc of a circle centred between the eyes, `smile` units across, its ends `sweep` degrees either side of its
   * lowest point, so it curves up around the eyes. */
  smileY: number;
  smile: number;
  sweep: number;
};

/** A dork's own face, fixed by its id: its colours, whether it wears glasses, how close its eyes sit, how big they are, its mood. */
export type FaceTraits = { palette: number; glasses: "none" | "round" | "big"; gap: "tight" | "close" | "mid" | "wide" | "sides"; eyes: "small" | "mid" | "big"; mood: FaceMood };

const GLASSES = ["none", "round", "round", "big", "big"] as const;
const GAPS = ["close", "mid", "mid", "wide"] as const;
/** Bare faces also come in two exaggerated shapes: eyes high and tight over a lower smile, or out on the sides with the smile between. */
const BARE_GAPS = ["tight", "close", "mid", "mid", "wide", "sides"] as const;
const EYES = ["small", "mid", "mid", "big"] as const;
/** Resting moods, the happy ones more often. Sad is a choice, never a resting face. */
const RESTING: FaceMood[] = ["happy", "happy", "happy", "delighted", "delighted", "calm", "focused", "surprised"];

/** A dork's face from its id; each trait from its own hash, so they vary apart. */
export function faceTraits(seed: string | undefined): FaceTraits {
  const pick = <T>(list: readonly T[], salt: string) => list[faceHash(`${seed ?? ""}:${salt}`) % list.length]!;
  const glasses = pick(GLASSES, "glasses");
  return { palette: facePalette(seed), glasses, gap: pick(glasses === "none" ? BARE_GAPS : GAPS, "gap"), eyes: pick(EYES, "eyes"), mood: pick(RESTING, "mood") };
}

/**
 * A face's code, to name and sort faces: the palette's letter, three digits for glasses (0 none, 1 round, 2 big), eye spacing (0 tight,
 * 1 close, 2 mid, 3 wide, 4 on the sides) and eye size (1 small, 2 mid, 3 big), then the mood's letter. `I-022-H` is lilac, no glasses, mid spacing, mid eyes,
 * happy: the app icon's face.
 */
export const PALETTE_CODES = ["V", "M", "S", "L", "I", "C"] as const;
/** The palettes' names, in code order: Violet, Mint, Sunset, Lagoon, Iris (lilac), Citrus. */
export const PALETTE_NAMES = ["Violet", "Mint", "Sunset", "Lagoon", "Iris", "Citrus"] as const;
const GLASSES_CODES = { none: "0", round: "1", big: "2" } as const;
const GAP_CODES = { tight: "0", close: "1", mid: "2", wide: "3", sides: "4" } as const;
const EYE_CODES = { small: "1", mid: "2", big: "3" } as const;
const MOOD_CODES: Record<FaceMood, string> = { happy: "H", delighted: "D", focused: "F", surprised: "O", calm: "C", sad: "S" };

export function faceCode(t: FaceTraits) {
  return `${PALETTE_CODES[t.palette]}-${GLASSES_CODES[t.glasses]}${GAP_CODES[t.gap]}${EYE_CODES[t.eyes]}-${MOOD_CODES[t.mood]}`;
}

const keyOf = <T extends string>(codes: Record<T, string>, c: string | undefined) => (Object.keys(codes) as T[]).find((k) => codes[k] === c);

/** The traits a code names (`I-022-H`), or undefined for a code that names none. */
export function parseFaceCode(code: string): FaceTraits | undefined {
  const m = /^([A-Z])-(\d)(\d)(\d)-([A-Z])$/.exec(code.trim().toUpperCase());
  if (!m) return undefined;
  const palette = PALETTE_CODES.indexOf(m[1] as (typeof PALETTE_CODES)[number]);
  const [glasses, gap, eyes, mood] = [keyOf(GLASSES_CODES, m[2]), keyOf(GAP_CODES, m[3]), keyOf(EYE_CODES, m[4]), keyOf(MOOD_CODES, m[5])];
  return palette >= 0 && glasses && gap && eyes && mood ? { palette, glasses, gap, eyes, mood } : undefined;
}

/** Half the distance between the eyes, by glasses (big lenses push them apart) and spacing. Behind glasses, tight and sides fall back
 * to close and wide. */
const HALF_GAP = {
  none: { tight: 9, close: 11, mid: 14, wide: 17, sides: 24 },
  round: { tight: 13, close: 13, mid: 16, wide: 18, sides: 18 },
  big: { tight: 18, close: 18, mid: 19, wide: 20, sides: 20 },
} as const;
const EYE_SIZE = { small: [8, 11], mid: [10, 14], big: [12, 17] } as const;

export function faceLayout(t: FaceTraits): FaceLayout {
  const g = HALF_GAP[t.glasses][t.gap];
  // Lenses meet at the bridge: as wide as the gap allows, never so wide they leave the orb.
  const lens = t.glasses === "none" ? undefined : t.glasses === "big" ? Math.min(g - 1.5, 18.5) : Math.min(g - 2.5, 14);
  // Bare eyes are never small: alone on the orb, small ones read as a blank face.
  const [w, h] = lens ? ([Math.min(EYE_SIZE[t.eyes][0], lens * 0.7), Math.min(EYE_SIZE[t.eyes][1], lens * 1.05)] as const) : EYE_SIZE[t.eyes === "small" ? "mid" : t.eyes];
  const eyeX = [50 - g, 50 + g] as const;
  const shape = lens ? undefined : t.gap;
  // A little above the middle: a face set high on the ball reads cleaner. Tight eyes sit higher still; eyes on the sides, lower.
  const eyeY = lens ? 39 : shape === "tight" ? 33 : shape === "sides" ? 41 : 37;
  // Eyes on the sides: a small smile between them, at their height.
  if (shape === "sides") return { eyeX, eyeY, eye: [w, h], smileY: eyeY - 5, smile: 12, sweep: 56 };
  // Tight eyes: the smile drops a little below them.
  const smileY = eyeY - 2 + (shape === "tight" ? 5 : 0);
  // The smile wraps round under the eyes (or the lenses), clear of them by a few units.
  const clear = lens ? lens + 4.5 : h / 2 + 4;
  const smile = Math.max(20, Math.min(34, g + clear * 0.72));
  let sweep = 62;
  for (; sweep > 24; sweep -= 2) {
    const a = ((90 - sweep) * Math.PI) / 180;
    const [x, y] = [50 + smile * Math.cos(a), smileY + smile * Math.sin(a)];
    if (Math.hypot(x - (50 + g), y - (eyeY - (lens ? 1 : 0))) >= clear) break;
  }
  return { eyeX, eyeY, eye: [w, h], lens, smileY, smile, sweep };
}

/** Which way the face looks, in radians: yaw turns it to the viewer's right, pitch tips it up. */
export type FaceTurn = { yaw: number; pitch: number };

/** Some moods look away: focused down at its work, surprised up, calm off to one side, sad down. */
export const FACE_MOOD_TURN: Record<FaceMood, FaceTurn> = {
  happy: { yaw: 0, pitch: 0 },
  delighted: { yaw: 0, pitch: 0.1 },
  focused: { yaw: -0.32, pitch: -0.14 },
  surprised: { yaw: 0.1, pitch: 0.2 },
  calm: { yaw: 0.3, pitch: 0.04 },
  sad: { yaw: -0.12, pitch: -0.3 },
};

/** Asleep, every dork has this one face, looking down. */
const SLEEPING: FaceTraits = { palette: 0, glasses: "none", gap: "mid", eyes: "mid", mood: "calm" };
const SLEEPING_TURN: FaceTurn = { yaw: 0, pitch: -0.38 };
const BARE_SLEEPING_TURN: FaceTurn = { yaw: 0, pitch: -0.08 };

/** What a face shows in a state: asleep, the one sleeping face on grey; on error, its own face on red; else its own face and colours,
 * or the asleep grey with `grey` (an empty state's face, awake but nobody's). */
export function resolveFace(
  state: FaceState,
  seed: string | undefined,
  fixed: Partial<FaceTraits> | undefined,
  mood: FaceMood | undefined,
  turn: Partial<FaceTurn> | undefined,
  bare: boolean,
  grey = false,
) {
  // Bare, it sleeps with a smile, its head level: tipped down and with a small mouth it would be a sliver in the box, next to the other states' faces.
  if (state === "asleep" && bare) return { traits: SLEEPING, feel: "happy" as FaceMood, p: FACE_ASLEEP_COLOURS, look: { ...BARE_SLEEPING_TURN, ...turn } };
  if (state === "asleep") return { traits: SLEEPING, feel: SLEEPING.mood, p: FACE_ASLEEP_COLOURS, look: { ...SLEEPING_TURN, ...turn } };
  const traits = { ...faceTraits(seed), ...fixed };
  const feel = mood ?? traits.mood;
  const p = state === "error" ? FACE_ERROR_COLOURS : grey ? FACE_ASLEEP_COLOURS : FACE_COLOURS[traits.palette]!;
  return { traits, feel, p, look: { ...FACE_MOOD_TURN[feel], ...turn } };
}

export type FacePt = readonly [number, number];
const ORB_R = 46;

/**
 * The orb is a sphere: the face is drawn flat (0 to 100, as before), then each point is wrapped onto the ball (its distance from the
 * middle becomes an angle round it), turned, and seen from the front. So the face curves round the ball, and a turned face slides
 * toward the edge and narrows there. `z` is how far the point faces the viewer (below 0, it is round the back).
 */
export function faceSphere({ yaw, pitch }: FaceTurn) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return (u: number, v: number) => {
    const [lon, lat] = [(u - 50) / ORB_R, (v - 50) / ORB_R];
    const [x0, y0, z0] = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
    const [x1, z1] = [x0 * cy + z0 * sy, -x0 * sy + z0 * cy];
    const [y2, z2] = [y0 * cp - z1 * sp, y0 * sp + z1 * cp];
    return [50 + ORB_R * x1, 50 + ORB_R * y2, z2] as const;
  };
}
export type FaceProjection = ReturnType<typeof faceSphere>;

/** A number rounded to two places, as face paths write them. */
export const faceRound = (v: number) => Math.round(v * 100) / 100;
const n = faceRound;

/** A flat outline as a path on the ball, broken where it goes round the back. */
export function onBall(pts: readonly FacePt[], project: FaceProjection, close = false) {
  let d = "";
  let pen = false;
  for (const [u, v] of pts) {
    const [x, y, z] = project(u, v);
    if (z < 0.04) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${n(x)} ${n(y)}`;
    pen = true;
  }
  return close && d ? `${d}Z` : d;
}

const steps = (count: number) => Array.from({ length: count + 1 }, (_, i) => i / count);
/** Points on a circle round (cx, cy), from `a0` to `a1` degrees clockwise from its right. */
export const arcPts = (cx: number, cy: number, r: number, a0: number, a1: number, count = 36): FacePt[] =>
  steps(count).map((t) => {
    const a = ((a0 + (a1 - a0) * t) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
export const ellipsePts = (cx: number, cy: number, rx: number, ry: number, count = 40): FacePt[] => steps(count).map((t) => [cx + rx * Math.cos(t * 2 * Math.PI), cy + ry * Math.sin(t * 2 * Math.PI)]);
export const quadPts = ([x0, y0]: FacePt, [cx, cy]: FacePt, [x1, y1]: FacePt, count = 24): FacePt[] =>
  steps(count).map((t) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t ** 2 * x1, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t ** 2 * y1]);

/** An arc of the smile's circle (radius `r`), `sweep` degrees either side of its lowest point, drawn right to left. */
export const smilePts = (l: FaceLayout, r: number, sweep: number) => arcPts(50, l.smileY, r, 90 - sweep, 90 + sweep);

/** A mood's mouth as flat points: an open line, or a closed shape (`closed`), which an open grin (`grin`) also fills. */
export function mouthShape(mood: FaceMood, l: FaceLayout): { pts: FacePt[]; closed?: boolean; grin?: boolean } {
  const r = l.smile;
  switch (mood) {
    case "happy":
      return { pts: smilePts(l, r, l.sweep) };
    case "delighted": {
      // The smile's arc closed by a shallow curve across its ends: an open grin.
      const arc = smilePts(l, r, l.sweep - 6);
      const [start, end] = [arc[0]!, arc[arc.length - 1]!];
      return { pts: [...arc, ...quadPts(end, [50, start[1] + r * 0.06], start)], closed: true, grin: true };
    }
    case "focused":
      return { pts: smilePts(l, r * 0.8, l.sweep * 0.5) };
    case "calm":
      return { pts: smilePts(l, r * 0.78, l.sweep * 0.36) };
    case "surprised":
      return { pts: ellipsePts(50, l.smileY + r * 0.78, 4.8, 6), closed: true };
    case "sad": {
      const y = l.smileY + r * 0.88;
      const w = r * 0.42;
      return { pts: quadPts([50 - w, y], [50, y - r * 0.34], [50 + w, y]) };
    }
  }
}

/** A closed eye (asleep): a short arc curving down. */
export const closedEyePts = (x: number, l: FaceLayout) => quadPts([x - 6, l.eyeY], [x, l.eyeY + 5], [x + 6, l.eyeY]);

/** The face's lens outlines and bridge, as flat point runs (empty without glasses). */
export function lensPts(l: FaceLayout): FacePt[][] {
  if (l.lens === undefined) return [];
  return [...l.eyeX.map((x) => ellipsePts(x, l.eyeY - 1, l.lens!, l.lens!)), quadPts([l.eyeX[0] + l.lens, l.eyeY - 2], [50, l.eyeY - 6], [l.eyeX[1] - l.lens, l.eyeY - 2])];
}

/** An open eye's size: a surprised face opens its eyes wide. */
const eyeSize = (l: FaceLayout, wide: boolean) => (wide ? ([l.eye[0] * 1.2, l.eye[1] * 1.15] as const) : l.eye);

/** An open eye on the ball, in the 100-unit box: an ellipse `w` by `h` centred on (`cx`, `cy`), turned `tilt` degrees. `x` is its
 * flat centre, a stable key. */
export type FaceEye = { x: number; cx: number; cy: number; w: number; h: number; tilt: number };

/**
 * The open eyes, wrapped onto the ball: each placed where its middle lands, as wide and tall as its edges land apart, tipped to follow
 * the ball's curve, and gone once it turns round the back.
 */
export function projectEyes(l: FaceLayout, wide: boolean, project: FaceProjection): FaceEye[] {
  const [w, h] = eyeSize(l, wide);
  return l.eyeX.flatMap((x) => {
    const [cx, cy, cz] = project(x, l.eyeY);
    if (cz < 0.12) return [];
    const [lx, ly] = project(x - w / 2, l.eyeY);
    const [rx, ry] = project(x + w / 2, l.eyeY);
    const [tx, ty] = project(x, l.eyeY - h / 2);
    const [bx, by] = project(x, l.eyeY + h / 2);
    return [{ x, cx, cy, w: Math.hypot(rx - lx, ry - ly), h: Math.hypot(bx - tx, by - ty), tilt: (Math.atan2(ry - ly, rx - lx) * 180) / Math.PI }];
  });
}

/**
 * What a face covers on the ball, in the 100-unit box: its eyes, lenses and mouth, projected as they are drawn (so a turned face
 * counts where it lands). A bare face is fitted to its box by this (`fitBareFace`).
 */
export function faceInkBox(l: FaceLayout, feel: FaceMood, eyes: "open" | "wide" | "closed", project: FaceProjection): FaceInkBox | undefined {
  const pts: (readonly [number, number])[] = [];
  const line = (run: readonly FacePt[]) => {
    for (const [u, v] of run) {
      const [x, y, z] = project(u, v);
      if (z >= 0.04) pts.push([x, y]);
    }
  };
  const [w, h] = eyeSize(l, eyes === "wide");
  for (const x of l.eyeX) {
    if (eyes === "closed") line(closedEyePts(x, l));
    else {
      const [, , z] = project(x, l.eyeY);
      if (z >= 0.12) {
        const [x0, y0] = project(x - w / 2, l.eyeY - h / 2);
        const [x1, y1] = project(x + w / 2, l.eyeY + h / 2);
        pts.push([x0, y0], [x1, y1]);
      }
    }
  }
  for (const run of lensPts(l)) line(run);
  line(mouthShape(feel, l).pts);
  if (!pts.length) return undefined;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

export type FaceDrawingOptions = {
  state: FaceState;
  /** The dork's id (or saved face seed): the same seed always draws the same face. */
  seed?: string;
  /** Fixes some traits instead of reading them from `seed`. */
  traits?: Partial<FaceTraits>;
  /** How it feels now; without one, its resting mood. */
  mood?: FaceMood;
  /** Which way the face looks, over its mood's own turn. */
  turn?: Partial<FaceTurn>;
  /** Tilts the ball back so the face looks up, 0 to 1. */
  lookUp?: number;
  /** `ball`: the face on its orb. `none`: the face alone, fitted to its box, in `currentColor`. */
  fill?: "ball" | "none";
  /** Forces white or dark lines; without it, whichever the orb holds best. */
  ink?: "light" | "dark";
  /** The face's size in pixels: a bare face's lines keep a minimum width on screen. */
  size?: number;
  /** Every line's width on screen in pixels, for a small bare face set among icons (a sidebar row's, as thin as its Lucide icons);
   * without it, FACE_STROKE floored at FACE_MIN_LINE_PX. */
  linePx?: number;
  /** `grey`: the asleep grey orb whatever its state and mood (an empty state's face); error stays red. */
  tone?: "grey";
};

/** Everything a renderer needs to draw one face, in the 100-unit box (viewBox `0 0 100 100`). */
export type FaceDrawing = {
  traits: FaceTraits;
  /** The mood it shows. */
  mood: FaceMood;
  /** The orb's colours (grey asleep, red on error), and its edge (the base, deepened) for a light surface. */
  palette: FacePaletteColours;
  edge: string;
  /** The face's line colour, and the fill inside an open grin (`currentColor` for a bare face). */
  line: string;
  inside: string;
  /** The width of every line (mouth, lenses and bridge, closed eyes), in the 100-unit box, drawn with round caps and joins. */
  stroke: number;
  eyes: "open" | "wide" | "closed";
  /** Open eyes as ellipses (none while asleep, or when an eye turns round the back). */
  openEyes: FaceEye[];
  /** Closed eyes (asleep) as paths. */
  closedEyes: string[];
  /** The lenses' outlines (closed) and bridge, as paths. */
  lenses: string[];
  /** The mouth: a path, filled with `fill` when it is an open grin, else a line. */
  mouth: { d: string; fill?: string };
  /** A bare face's fit to its box (`fitBareFace`); none on the ball. */
  fit?: FaceFit;
  /** Whether the face moves in this state. */
  moving: boolean;
};

/** One face, ready to draw: its colours, line colour and widths, and its eyes, lenses and mouth projected onto the ball. */
export function faceDrawing({ state, seed, traits: fixed, mood, turn, lookUp, fill = "ball", ink, size = 40, linePx, tone }: FaceDrawingOptions): FaceDrawing {
  const bare = fill === "none";
  const { traits, feel, p, look } = resolveFace(state, seed, fixed, mood, turn, bare, tone === "grey");
  const eyes = state === "asleep" ? "closed" : feel === "surprised" ? "wide" : "open";
  const l = faceLayout(traits);
  // Looking up (the app icon) tips the face up the ball.
  const project = faceSphere({ yaw: look.yaw, pitch: look.pitch + (lookUp ?? 0) * 0.42 });
  const fit = bare ? fitBareFace(faceInkBox(l, feel, eyes, project)) : undefined;
  // One line width for the mouth, lenses and closed eyes, scaled with the face's size and floored at FACE_MIN_LINE_PX on screen.
  // Bare, it is as wide on screen whatever the face was scaled by to fit its box (`fit.scale`), and wider (no orb colour behind it).
  const weight = linePx ? (linePx * 100) / size / BARE_FACE_SCALE : Math.max(FACE_STROKE, (FACE_MIN_LINE_PX * 100) / size / BARE_FACE_SCALE);
  const stroke = fit ? (weight * BARE_FACE_SCALE) / fit.scale : weight;
  const line = bare ? "currentColor" : faceLineColor(state, p, ink);
  const inside = bare ? "currentColor" : FACE_DARK_INK;
  const { pts, closed, grin } = mouthShape(feel, l);
  return {
    traits,
    mood: feel,
    palette: p,
    edge: shadeHex(p.base, 0.3),
    line,
    inside,
    stroke,
    eyes,
    openEyes: eyes === "closed" ? [] : projectEyes(l, eyes === "wide", project),
    closedEyes: eyes === "closed" ? l.eyeX.map((x) => onBall(closedEyePts(x, l), project)) : [],
    lenses: lensPts(l).map((run, i, all) => onBall(run, project, i < all.length - 1)),
    mouth: { d: onBall(pts, project, closed), fill: grin ? inside : undefined },
    fit,
    moving: isFaceMoving(state, bare),
  };
}
