/** "just now", "5m ago", "3h ago", "2d ago". */
export function ago(at: number | string | null | undefined, now = Date.now()): string | undefined {
  if (at === null || at === undefined) return undefined;
  const t = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(t)) return undefined;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** A row's time, as the desktop sidebar writes it (apps/web/src/lib/time.ts): now, 5m, 3h, 2d, 1w. */
export function since(ms: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - ms) / 60000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 7 ? `${d}d` : `${Math.floor(d / 7)}w`;
}

/** A chat's last message from its preview: a dork's reply split into messages on `---` ends with the last one (AppSidebar's rule). */
export const lastMessage = (text?: string) =>
  text
    ?.split(/^\s*---\s*$|\s---\s/m)
    .map((p) => p.trim())
    .filter(Boolean)
    .at(-1) || undefined;

/** The part of `owner/name` after the owner. */
export const repoName = (repo: string) => repo.slice(repo.indexOf("/") + 1);

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
