import { SKILL_NAME } from "@dorks/shared";

// A GitHub tarball read into memory, and the Agent Skills in it (docs/skills.md). Pure, so it is tested without the network.

export interface TarFile {
  /** Relative to the repository root (GitHub's `<owner>-<repo>-<sha>/` top folder removed). */
  path: string;
  data: Uint8Array;
  exec: boolean;
}

export const MAX_TARBALL_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;
export const MAX_SKILL_FILES = 1000;
export const MAX_SKILL_BYTES = 8 * 1024 * 1024;
/** A file's path in its skill folder; the bridge's schema refuses longer ones (`skillFile` in @dorks/shared). */
export const MAX_SKILL_PATH = 512;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const cstr = (b: Uint8Array, start: number, len: number) => {
  const s = b.subarray(start, start + len);
  const end = s.indexOf(0);
  return text(end >= 0 ? s.subarray(0, end) : s);
};
const octal = (b: Uint8Array, start: number, len: number) => parseInt(cstr(b, start, len).trim() || "0", 8);

/** `key=value` records of a pax header (`<len> key=value\n`). `len` counts bytes, so records are cut from the bytes, then decoded. */
function pax(b: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < b.length) {
    const sp = b.indexOf(0x20, i);
    const len = sp > i ? Number(text(b.subarray(i, sp))) : NaN;
    if (!(len > 0) || i + len > b.length) break;
    const rec = text(b.subarray(sp + 1, i + len - 1)); // without the trailing newline
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

async function gunzip(gz: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([gz as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    n += r.value.length;
    if (n > MAX_UNPACKED_BYTES) {
      await reader.cancel();
      throw new RangeError("the tarball unpacks to more than 128 MiB");
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The regular files of a gzipped tar (ustar, pax and GNU long names), top folder stripped. Links and devices are skipped. */
export async function untar(gz: Uint8Array): Promise<TarFile[]> {
  const b = await gunzip(gz);
  const files: TarFile[] = [];
  let next: { path?: string; size?: number } = {};
  for (let off = 0; off + 512 <= b.length;) {
    const h = b.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const type = String.fromCharCode(h[156]!);
    const size = next.size ?? octal(h, 124, 12);
    const body = b.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") next = { ...next, ...paxEntry(body) };
    else if (type === "L") next = { ...next, path: cstr(body, 0, body.length) };
    else if (type !== "g") {
      const prefix = cstr(h, 345, 155);
      const name = next.path ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
      next = {};
      const path = name.split("/").slice(1).join("/");
      if ((type === "0" || type === "\0" || type === "7") && path) files.push({ path, data: body, exec: (octal(h, 100, 8) & 0o111) !== 0 });
    }
  }
  return files;
}

function paxEntry(body: Uint8Array): { path?: string; size?: number } {
  const p = pax(body);
  return { ...(p.path ? { path: p.path } : {}), ...(p.size ? { size: Number(p.size) } : {}) };
}

/** `name` and `description` from SKILL.md's YAML frontmatter: plain, quoted and block (`|`, `>`) scalars. Nothing else is read. */
export function frontmatter(md: string): { name?: string; description?: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/.exec(md);
  if (!m) return {};
  const lines = m[1]!.split(/\r?\n/);
  const out: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]!);
    if (!kv || (kv[1] !== "name" && kv[1] !== "description")) continue;
    let v = kv[2]!.trim();
    if (/^[|>][+-]?$/.test(v)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) block.push(lines[++i]!.trim());
      v = v.startsWith("|") ? block.join("\n").trim() : block.filter(Boolean).join(" ");
    } else v = unquote(v);
    out[kv[1]] = v;
  }
  return out;
}

function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v.replace(/\s+#.*$/, "");
}

/** A name that meets the Agent Skills rule: as written when it does, else the folder name made to fit. */
function skillName(declared: string | undefined, folder: string): string {
  if (declared && SKILL_NAME.test(declared)) return declared;
  const slug = (declared || folder)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug || "skill";
}

export interface FoundSkill {
  name: string;
  description: string;
  /** The folder in the repository, `""` for the root. */
  path: string;
  /** Relative to the skill folder. */
  files: TarFile[];
  bytes: number;
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const under = (path: string, dir: string) => dir === "" || path === dir || path.startsWith(`${dir}/`);
const skipped = (p: string) => p.split("/").some((s) => SKIP_DIRS.has(s));

/**
 * The skills under `root`: a SKILL.md right there is the one skill (as `npx skills add` does); otherwise every folder below with a
 * SKILL.md. A skill's files are its folder, minus any skill folder nested in it. `fallback` names a skill at the repository root.
 */
export function findSkills(files: TarFile[], root: string, fallback: string): FoundSkill[] {
  const isSkill = (f: TarFile) => /(^|\/)SKILL\.md$/i.test(f.path) && under(f.path, root) && !skipped(f.path);
  const marks = files.filter(isSkill);
  const top = marks.find((f) => dirOf(f.path) === root);
  const all = marks.map((f) => dirOf(f.path));
  const dirs = top ? [root] : all;
  const seen = new Set<string>();
  const out: FoundSkill[] = [];
  for (const dir of dirs.sort()) {
    const nested = all.filter((d) => d !== dir && under(d, dir)); // every skill folder below, also when only this one is chosen
    const own = files.filter((f) => under(f.path, dir) && !skipped(f.path) && !nested.some((d) => under(f.path, d)));
    const rel = own.map((f) => ({ ...f, path: dir ? f.path.slice(dir.length + 1) : f.path }));
    const md = rel.find((f) => /^SKILL\.md$/i.test(f.path));
    if (!md) continue;
    const fm = frontmatter(text(md.data));
    const name = skillName(fm.name, dir ? dir.slice(dir.lastIndexOf("/") + 1) : fallback);
    if (seen.has(name)) continue;
    seen.add(name);
    const withMd = rel.map((f) => (f === md && f.path !== "SKILL.md" ? { ...f, path: "SKILL.md" } : f));
    out.push({ name, description: (fm.description ?? "").slice(0, 1024), path: dir, files: withMd, bytes: withMd.reduce((n, f) => n + f.data.length, 0) });
  }
  return out;
}

/**
 * The skill folder's identity: what the bridge compares to decide whether to fetch it again. Synchronous because the server computes
 * it while building a sandbox's configuration, and WebCrypto's digest is async only: hence SHA-256 by hand below.
 */
export function skillDigest(files: readonly { path: string; data: Uint8Array; exec: boolean }[]): string {
  const lines = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}\0${f.exec ? 1 : 0}\0${sha256Hex(f.data)}\n`)
    .join("");
  return sha256Hex(new TextEncoder().encode(lines));
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** SHA-256 (FIPS 180-4) as lowercase hex. */
function sha256Hex(data: Uint8Array): string {
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(data.length / 2 ** 29));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += k;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}
