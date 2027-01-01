import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { isChatWorking } from "@/lib/dorkState";
import { repoName } from "@/lib/format";
import { isDork } from "@/lib/screenKind";
import type { ActivitySessionState, ActivityStatus, SessionsWidgetProps, WidgetSessionItem, WidgetSessionStatus } from "./types";

const MAX_WIDGET_SESSIONS = 8;

type PrSummary = {
  prNumber?: number;
  prCount?: number;
  prState?: "open" | "merged" | "closed";
  conflict?: boolean;
};

function leadPrOf(chat: Dork): PrSummary {
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  if (!prs.length) return {};
  const lead = prs.filter((p) => p.state === "open").pop() ?? prs[prs.length - 1];
  const conflict = prs.some((p) => p.state === "open" && p.conflict) || undefined;
  return {
    ...(lead?.number ? { prNumber: lead.number } : {}),
    ...(prs.length > 1 ? { prCount: prs.length } : {}),
    ...(lead?.state ? { prState: lead.state } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function widgetStatusOf(chat: Dork, prState?: "open" | "merged" | "closed"): WidgetSessionStatus {
  if (isChatWorking(chat)) return "working";
  if (chat.state === "error") return "error";
  if (chat.needsAttention) return "attention";
  if (chat.unread) return "unread";
  if (prState === "open") return "pr_open";
  if (prState === "merged") return "pr_merged";
  if (prState === "closed") return "pr_closed";
  return "idle";
}

function fallbackTitle(chat: Dork): string {
  return chat.title?.trim() || (isDork(chat) ? "New dork" : "New worker");
}

function activityTimestamp(chat: Dork): number {
  return chat.lastActivityAt || chat.createdAt || 0;
}

/**
 * Top-level sessions (standalone workers and top-level dorks), ordered by most recent activity.
 * Sub-workers owned by a live dork stay rolled up under their dork, matching the sidebar.
 */
function topLevelLive(dorks: readonly Dork[]): Dork[] {
  const live = dorks.filter((d) => !d.archived);
  const nerdIds = new Set(live.filter((d) => isDork(d)).map((d) => d.id));
  return live.filter((d) => !(d.parentId && nerdIds.has(d.parentId))).sort((a, b) => activityTimestamp(b) - activityTimestamp(a) || a.id.localeCompare(b.id));
}

export function buildWidgetProps(dorks: readonly Dork[], header = "Dorks"): SessionsWidgetProps {
  const sessions: WidgetSessionItem[] = topLevelLive(dorks)
    .slice(0, MAX_WIDGET_SESSIONS)
    .map((chat) => {
      const pr = leadPrOf(chat);
      return {
        id: chat.id,
        title: fallbackTitle(chat),
        status: widgetStatusOf(chat, pr.prState),
        ...(pr.prNumber !== undefined ? { prNumber: pr.prNumber } : {}),
        ...(pr.prCount !== undefined ? { prCount: pr.prCount } : {}),
        ...(pr.prState !== undefined ? { prState: pr.prState } : {}),
        ...(pr.conflict ? { conflict: true } : {}),
      };
    });
  return { header, sessions };
}

function subtitleFor(chat: Dork, status: ActivityStatus, runningCount: number): string {
  if (status === "attention") {
    return chat.attention?.text?.trim() || "Needs attention";
  }
  if (status === "error") {
    return chat.error?.trim() || "Something went wrong";
  }
  if (status === "done") {
    return chat.repo ? repoName(chat.repo) : "Finished";
  }
  if (chat.statusNote?.trim()) return chat.statusNote.trim();
  if (runningCount > 1) return `${runningCount} sessions running`;
  if (chat.repo) return repoName(chat.repo);
  return "Working";
}

/**
 * Picks the active Live Activity state when at least one session is running.
 * Returns null when nothing is currently working.
 */
export function buildRunningActivityState(dorks: readonly Dork[], trackedStartedAt: ReadonlyMap<string, number>, now = Date.now()): ActivitySessionState | null {
  const live = dorks.filter((d) => !d.archived);
  const working = live.filter((d) => isChatWorking(d));
  if (!working.length) return null;

  const nerdIds = new Set(live.filter((d) => isDork(d)).map((d) => d.id));
  const topLevelWorking = working.filter((d) => !(d.parentId && nerdIds.has(d.parentId)));
  const pool = topLevelWorking.length ? topLevelWorking : working;
  const primary = [...pool].sort((a, b) => Number(Boolean(b.needsAttention)) - Number(Boolean(a.needsAttention)) || activityTimestamp(b) - activityTimestamp(a) || a.id.localeCompare(b.id))[0]!;

  const status: ActivityStatus = primary.needsAttention ? "attention" : "working";
  const pr = leadPrOf(primary);
  const startedAt = trackedStartedAt.get(primary.id) ?? now;
  return {
    id: primary.id,
    title: fallbackTitle(primary),
    subtitle: subtitleFor(primary, status, working.length),
    status,
    runningCount: working.length,
    ...(pr.prNumber !== undefined ? { prNumber: pr.prNumber } : {}),
    ...(pr.prState !== undefined ? { prState: pr.prState } : {}),
    startedAt,
  };
}

/**
 * Builds the terminal state shown briefly on the Lock Screen after tracked work finishes.
 */
export function buildFinishedActivityState(dorks: readonly Dork[], trackedId: string): ActivitySessionState | null {
  const session = dorks.find((d) => d.id === trackedId && !d.archived);
  if (!session) return null;
  const status: ActivityStatus = session.state === "error" ? "error" : session.needsAttention ? "attention" : "done";
  const pr = leadPrOf(session);
  return {
    id: session.id,
    title: fallbackTitle(session),
    subtitle: subtitleFor(session, status, 0),
    status,
    runningCount: 0,
    ...(pr.prNumber !== undefined ? { prNumber: pr.prNumber } : {}),
    ...(pr.prState !== undefined ? { prState: pr.prState } : {}),
  };
}
