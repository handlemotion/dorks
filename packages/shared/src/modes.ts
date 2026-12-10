// Modes (docs/modes.md): what kind of session a dork is. One table every layer reads: the server checks a new or switched dork
// against it, the bridge picks the agent's instructions and crew role from it, and the app picks the new session's chooser from it.

export const DORK_MODES = ["code", "nerd"] as const;
export type DorkMode = (typeof DORK_MODES)[number];

export interface ModeSpec {
  /** The name the app shows. */
  label: string;
  /** One line for the picker. */
  description: string;
  /** A new session in this mode needs a repository (`owner/name`). The others start in an empty work directory. */
  needsRepo: boolean;
  /** Its role in a crew (docs/crew.md): a nerd is a coordinator. A worker's role comes from its parent, not its mode. */
  crewRole: "coordinator" | null;
}

// The app says only two words (docs/modes.md, "Naming"): a dork (`nerd`, the identifier it keeps) and a worker (`code`).
export const MODES: Record<DorkMode, ModeSpec> = {
  code: { label: "Worker", description: "Work in a repository and open pull requests", needsRepo: true, crewRole: null },
  nerd: { label: "Dork", description: "Answer, research and run workers for the coding", needsRepo: false, crewRole: "coordinator" },
};

/**
 * A member's dorks (docs/modes.md, "Primary dork"): one primary, made at first run, that messages first and coordinates the rest, plus
 * at most this many specialists, one per job.
 */
export const MAX_SPECIALIST_DORKS = 10;
export const MAX_DORKS = 1 + MAX_SPECIALIST_DORKS;

/** The fields that pick a primary: a top-level dork (`mode: "nerd"`, no parent), live, and the one the server marked. */
export type PrimaryCandidate = { id: string; mode?: string | null; parentId?: string | null; archived?: boolean; primary?: boolean; createdAt: number };

/** The member's primary dork among `dorks`: the one the server marked, else the oldest live dork (an older server marks none). */
export function primaryDork<T extends PrimaryCandidate>(dorks: readonly T[] | undefined): T | undefined {
  const own = (dorks ?? []).filter((d) => d.mode === "nerd" && !d.parentId && !d.archived);
  return own.find((d) => d.primary) ?? [...own].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
}

export const isDorkMode = (v: unknown): v is DorkMode => typeof v === "string" && (DORK_MODES as readonly string[]).includes(v);

/** A stored or sent mode, read leniently: the retired `chat` mode (and anything unknown) is a code session. */
export const dorkModeOf = (v: unknown): DorkMode => (isDorkMode(v) ? v : "code");
