// The bridge handles three kinds of secrets: the per-dork bridge secret, the GitHub token, and the CLI env (Claude OAuth token +
// user CLI secrets). None may be logged or sent anywhere except where the protocol says. Everything user-visible goes through here.
const MIN_LEN = 6; // shorter values would shred ordinary words ("1", "true"); real secrets are longer

export class Redactor {
  private secrets = new Set<string>();
  /** The secrets longest first, sorted once per change instead of on every scrub (every log line and tool output). */
  private ordered: string[] | null = [];

  add(value: string | undefined | null) {
    if (value && value.length >= MIN_LEN && !this.secrets.has(value)) {
      this.secrets.add(value);
      this.ordered = null;
    }
  }

  addAll(values: Iterable<string>) {
    for (const v of values) this.add(v);
  }

  /** Replaces every known secret value (longest first, so a secret containing another is fully masked). */
  scrub(text: string): string {
    this.ordered ??= [...this.secrets].sort((a, b) => b.length - a.length);
    let out = text;
    for (const s of this.ordered) if (out.includes(s)) out = out.split(s).join("[redacted]");
    return out;
  }
}

/** Fixed-vocabulary logger: callers pass short messages and non-secret fields; errors are reduced to their name/code. */
export function makeLogger(tag: string, redactor: Redactor, sink: (line: string) => void = (l) => console.log(l)) {
  return (...parts: unknown[]) => sink(`[bridge ${tag} ${process.uptime().toFixed(1)}s] ${redactor.scrub(parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" "))}`);
}
export type Log = ReturnType<typeof makeLogger>;

/** A short, safe description of a thrown value: never the message of arbitrary errors (they can echo env). */
export function errTag(e: unknown): string {
  const x = e as { data?: { code?: unknown }; code?: unknown; name?: unknown } | null;
  const code = x?.data?.code ?? x?.code;
  return typeof code === "string" ? code : typeof x?.name === "string" ? x.name : "error";
}
