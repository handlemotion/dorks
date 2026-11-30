export type Json = Record<string, unknown>;

/** `v` when it is a plain object, else an empty one. */
export const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/** `v` when it is a string, else "". */
export const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A JSON line, or null when the line is not JSON. */
export function parseLine(line: string): Json | null {
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
}
