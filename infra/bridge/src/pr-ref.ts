import type { PrRef } from "@dorks/shared";

// PR references as people and tools write them. Pure, so the short-lived commands (`dorks`, the gh shim) stay light.

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PR_URL = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?![\d])/g;
const SHORT_REF = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,9})$/;

export const validRepo = (repo: string) => REPO.test(repo) && !repo.split("/").some((p) => p === "." || p === "..");

export function toRef(repo: string | undefined, number: string | number | undefined): PrRef | null {
  const n = Number(number);
  return repo && validRepo(repo) && Number.isInteger(n) && n > 0 ? { repo, number: n } : null;
}

/** `https://github.com/owner/name/pull/12` (a trailing path, query or fragment is fine) or `owner/name#12`. */
export function parsePrRef(input: string): PrRef | null {
  const s = input.trim();
  const short = SHORT_REF.exec(s);
  if (short) return toRef(short[1], short[2]);
  if (!/^https?:\/\//.test(s)) return null;
  const url = [...s.matchAll(PR_URL)];
  return url.length === 1 && url[0]!.index === 0 ? toRef(url[0]![1], url[0]![2]) : null;
}

/** Every distinct PR URL in a piece of text (command output), in order of appearance. */
export function findPrUrls(text: string): PrRef[] {
  const seen = new Set<string>();
  const out: PrRef[] = [];
  for (const m of text.matchAll(PR_URL)) {
    const ref = toRef(m[1], m[2]);
    if (ref && !seen.has(`${ref.repo}#${ref.number}`)) {
      seen.add(`${ref.repo}#${ref.number}`);
      out.push(ref);
    }
  }
  return out;
}

export const prLabel = (r: PrRef) => `${r.repo}#${r.number}`;

/** The backend stores `repo` lowercase (GitHub names are case-insensitive), while URLs and remotes keep the author's casing. */
export const samePr = (a: PrRef, b: PrRef) => a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase();

/** A PR a command looked at: `repo` unknown when it was named by number in the current repository (`gh pr checks 12`). */
export type SeenPr = { repo?: string; number: number };

const GH_PR = /\bgh\b[^;&|\n]*?\bpr\s+(view|checks|diff|merge|review|comment|ready|edit|checkout)\b([^;&|\n]*)/g;
const GH_API_PULL = /\brepos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pulls\/(\d{1,9})\b/g;
const REPO_FLAG = /(?:^|\s)(?:-R|--repo)[=\s]+["']?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/;

/**
 * The PRs a shell command inspects or acts on: `gh pr view|checks|diff|merge|… <n | url | branch>` (with `-R owner/name`), and
 * `gh api repos/owner/name/pulls/<n>`. `output` names the repository when the command gave only a number (`gh pr view` prints the URL).
 * A branch name or no argument (the current branch's PR) is not resolved: those are the agent's own PRs, already followed.
 */
export function inspectedPrs(command: string, output = ""): SeenPr[] {
  const out: SeenPr[] = [];
  const add = (pr: SeenPr) => {
    if (!out.some((o) => o.number === pr.number && (o.repo ?? "").toLowerCase() === (pr.repo ?? "").toLowerCase())) out.push(pr);
  };
  for (const m of command.matchAll(GH_PR)) {
    const args = m[2]!;
    const repo = REPO_FLAG.exec(args)?.[1];
    // The first argument that names a PR (flag values such as `--json title` don't).
    const target = args
      .replace(REPO_FLAG, " ")
      .split(/\s+/)
      .map((a) => a.replace(/^["']|["']$/g, ""))
      .find((a) => /^#?\d{1,9}$/.test(a) || parsePrRef(a));
    if (!target) continue;
    const ref = parsePrRef(target);
    if (ref) add(ref);
    else {
      const number = Number(target.replace("#", ""));
      add({ repo: repo ?? findPrUrls(output).find((r) => r.number === number)?.repo, number });
    }
  }
  for (const m of command.matchAll(GH_API_PULL)) {
    const ref = toRef(m[1], m[2]);
    if (ref) add(ref);
  }
  return out;
}
