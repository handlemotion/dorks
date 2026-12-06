type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const s = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * A PR's own changes as of `head`, against where it forks from `base`: each file's added and removed lines, without hunk positions or
 * context (both move when the base moves). Undefined when GitHub cannot say in full (a file with no patch, too many files).
 */
export function changeSet(files: unknown): string | undefined {
  const list = Array.isArray(files) ? files : [];
  if (list.length >= 300) return undefined;
  const out: string[] = [];
  for (const f of list.map(obj).toSorted((a, b) => s(a.filename).localeCompare(s(b.filename)))) {
    const patch = typeof f.patch === "string" ? f.patch : undefined;
    // A binary or very large file has no patch: its content (blob) stands in.
    const body =
      patch === undefined
        ? Number(f.changes) > 0 || !s(f.sha)
          ? undefined
          : `blob ${s(f.sha)}`
        : patch
            .split("\n")
            .filter((l) => /^[+-]/.test(l))
            .join("\n");
    if (body === undefined) return undefined;
    out.push(`${s(f.status)} ${s(f.previous_filename)} ${s(f.filename)}\n${body}`);
  }
  return out.join("\n");
}
