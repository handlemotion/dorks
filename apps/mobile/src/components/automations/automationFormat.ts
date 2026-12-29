import type { AutomationRunSource, AutomationRunStatus, AutomationTrigger, GithubEvent, ScheduleEvery } from "@dorks/shared";
import type { StatusTone } from "@/components/PagePrimitives";
import { repoName } from "@/lib/format";

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export const SCHEDULE_LABELS: Record<ScheduleEvery, string> = {
  hour: "Every hour",
  day: "Every day",
  weekdays: "Weekdays",
  week: "Every week",
};

export const GITHUB_EVENT_LABELS: Record<GithubEvent, string> = {
  pr_opened: "PR opened",
  pr_pushed: "PR updated",
  pr_merged: "PR merged",
  issue_opened: "Issue opened",
  comment: "Comment",
};

export function formatTrigger(t: AutomationTrigger): string {
  if (t.kind === "schedule") {
    const min = t.time.split(":")[1] ?? "00";
    const when =
      t.every === "hour"
        ? `Every hour at :${min}`
        : t.every === "day"
          ? `Every day at ${t.time}`
          : t.every === "weekdays"
            ? `Weekdays at ${t.time}`
            : `Every ${WEEKDAYS[t.day] ?? "Monday"} at ${t.time}`;
    return [when, t.repo ? repoName(t.repo) : undefined].filter(Boolean).join(" · ");
  }
  if (t.kind === "github") {
    return `${GITHUB_EVENT_LABELS[t.event] ?? t.event} · ${repoName(t.repo)}`;
  }
  const kind = t.event === "sentry_issue" ? "New Sentry issue" : t.event === "sentry_spike" ? `Sentry spike (${t.threshold}+/h)` : "Sentry monitor failed";
  return [kind, t.project].filter(Boolean).join(" · ");
}

export function formatTriggersSummary(triggers: readonly AutomationTrigger[]): string {
  if (!triggers.length) return "Manual only";
  const first = formatTrigger(triggers[0]!);
  return triggers.length > 1 ? `${first} (+${triggers.length - 1})` : first;
}

export function formatNextRun(at: number | null | undefined, now = Date.now()): string | undefined {
  if (!at) return undefined;
  const diffMin = Math.round((at - now) / 60_000);
  if (diffMin <= 1) return "Next in a minute";
  if (diffMin < 60) return `Next in ${diffMin}m`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `Next in ${hours}h`;
  const days = Math.round(hours / 24);
  return days <= 1 ? "Next tomorrow" : `Next in ${days}d`;
}

export function formatRunSource(source: AutomationRunSource): string {
  switch (source) {
    case "manual":
      return "Manual";
    case "schedule":
      return "Schedule";
    case "pr_opened":
      return "PR opened";
    case "pr_pushed":
      return "PR updated";
    case "pr_merged":
      return "PR merged";
    case "issue_opened":
      return "Issue opened";
    case "comment":
      return "Comment";
    case "sentry_issue":
      return "Sentry issue";
    case "sentry_spike":
      return "Sentry spike";
    case "sentry_monitor":
      return "Sentry monitor";
    default:
      return source;
  }
}

export function automationRunTone(status: AutomationRunStatus): StatusTone {
  if (status === "started") return "success";
  if (status === "failed") return "danger";
  return "idle";
}

export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
