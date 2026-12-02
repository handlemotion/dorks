// The Verification card's graphic, as the app draws it (apps/web/src/components/VerificationScene.tsx): an isometric glass volume that
// fills one floor per step, floor up. Finished floors take the run's colour (blue while it runs, green once verified), the floor being
// worked on is a running outline, what is still to come a dashed ring. Ported with fixed light-theme colours for the marketing page.

type Pt = [number, number];
export type SceneStep = "pending" | "running" | "passed" | "skipped";

const VB_W = 160;
const VB_H = 150;
const SIDE = 54;
const TH = 7;
const GAP = 3.2;
const COS = Math.SQRT1_2;
const ELEV = 0.866;

const TONES = {
  blue: { top: "#bedbff", a: "#2b7fff", b: "#51a2ff", edge: "#155dfc" },
  green: { top: "#a4f4cf", a: "#00bc7d", b: "#00d492", edge: "#009966" },
};

function footprint(x0: number, y0: number, x1: number, y1: number, r: number, n = 6): Pt[] {
  const out: Pt[] = [];
  const corners: Pt[] = [
    [x1 - r, y0 + r],
    [x1 - r, y1 - r],
    [x0 + r, y1 - r],
    [x0 + r, y0 + r],
  ];
  corners.forEach(([cx, cy], c) => {
    for (let k = 0; k <= n; k++) {
      const a = ((-90 + 90 * c + (90 * k) / n) * Math.PI) / 180;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  });
  return out;
}

function hull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const h: Pt[] = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop();
      h.push(q);
    }
    return h.slice(0, -1);
  };
  return half(p).concat(half([...p].reverse()));
}

const d = (pts: Pt[]) => "M" + pts.map((q) => q[0].toFixed(1) + " " + q[1].toFixed(1)).join("L") + "Z";

export function VerificationScene({ steps, verified, className }: { steps: SceneStep[]; verified: boolean; className?: string }) {
  const tone = TONES[verified ? "green" : "blue"];
  const guide = { stroke: "#a3a3a3", strokeOpacity: 0.6 };
  const n = steps.length;
  const vh = n * (TH + GAP) + 9;
  const pad = 8;
  const vol = footprint(-pad, -pad, SIDE + pad, SIDE + pad, 7);
  const slab = footprint(0, 0, SIDE, SIDE, 6);
  const raw = (x: number, y: number, z: number): Pt => [(x - y) * COS, (x + y) * COS * 0.5 - z * ELEV];
  const [mx, my] = raw(SIDE / 2, SIDE / 2, vh / 2);
  const P = (x: number, y: number, z: number): Pt => {
    const [a, b] = raw(x, y, z);
    return [VB_W / 2 + a - mx, VB_H / 2 + b - my];
  };
  const ring = (fp: Pt[], z: number) => fp.map(([x, y]) => P(x, y, z));
  const zOf = (i: number) => 2 + i * (TH + GAP);
  const base = ring(vol, 0);
  const pick = (f: (a: Pt, b: Pt) => boolean) => base.reduce((b, q, i) => (f(q, base[b]!) ? i : b), 0);
  const drop = (i: number) => {
    const [x, y] = vol[i]!;
    return "M" + P(x, y, 0).join(" ") + "L" + P(x, y, vh).join(" ");
  };
  const near = [pick((a, b) => a[0] < b[0]), pick((a, b) => a[0] > b[0]), pick((a, b) => a[1] > b[1])];
  const far = pick((a, b) => a[1] < b[1]);
  const tint = { transition: "fill 700ms cubic-bezier(.32,.72,0,1), stroke 700ms cubic-bezier(.32,.72,0,1), stop-color 700ms cubic-bezier(.32,.72,0,1)" };
  return (
    <svg viewBox={"0 0 " + VB_W + " " + VB_H} className={className} aria-hidden>
      <defs>
        <linearGradient id="fs-scene-side" x1="0" x2="1">
          <stop offset="0" style={{ stopColor: tone.a, ...tint }} />
          <stop offset="1" style={{ stopColor: tone.b, ...tint }} />
        </linearGradient>
      </defs>
      <path d={d(ring(vol, 0))} fill="none" {...guide} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
      <path d={drop(far)} fill="none" {...guide} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
      {steps.map((state, i) => {
        const z = zOf(i);
        const sil = d(hull([...ring(slab, z), ...ring(slab, z + TH)]));
        const top = d(ring(slab, z + TH));
        if (state === "pending") return <path key={i} d={d(ring(slab, z))} fill="none" {...guide} strokeWidth={0.6} strokeDasharray="1.6 1.6" />;
        if (state === "running")
          return (
            <g key={i} style={{ color: "#2b7fff" }}>
              <path d={sil} fill="#fff" stroke="currentColor" strokeOpacity={0.3} strokeWidth={0.8} />
              <path d={sil} fill="none" stroke="currentColor" strokeWidth={1.1} strokeDasharray="5 4" className="fs-scene-march" />
              <path d={top} fill="none" stroke="currentColor" strokeOpacity={0.6} strokeWidth={0.7} />
            </g>
          );
        return (
          <g key={i} className="fs-scene-drop" opacity={state === "skipped" ? 0.4 : 1}>
            <path d={sil} fill="url(#fs-scene-side)" style={{ stroke: tone.edge, ...tint }} strokeWidth={0.6} />
            <path d={top} style={{ fill: tone.top, stroke: tone.edge, ...tint }} strokeWidth={0.6} />
          </g>
        );
      })}
      <path d={d(ring(vol, vh))} fill="none" {...guide} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
      <path d={near.map(drop).join("")} fill="none" {...guide} strokeWidth={0.6} strokeDasharray="1.6 1.6" />
    </svg>
  );
}
