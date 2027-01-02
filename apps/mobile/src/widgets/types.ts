export type WidgetSessionStatus = "working" | "attention" | "error" | "unread" | "pr_open" | "pr_merged" | "pr_closed" | "idle";

export type WidgetSessionItem = {
  id: string;
  title: string;
  status: WidgetSessionStatus;
  prNumber?: number;
  prCount?: number;
  prState?: "open" | "merged" | "closed";
  conflict?: boolean;
};

export type SessionsWidgetProps = {
  header: string;
  sessions: WidgetSessionItem[];
  signedOut?: boolean;
};

export type ActivityStatus = "working" | "attention" | "error" | "done";

export type ActivitySessionState = {
  id: string;
  title: string;
  subtitle: string;
  status: ActivityStatus;
  runningCount: number;
  prNumber?: number;
  prState?: "open" | "merged" | "closed";
  /** Epoch ms when the tracked work began, for SwiftUI's native live-ticking timer. */
  startedAt?: number;
};

export type WidgetUsageProvider = "claude" | "gemini" | "antigravity" | "boat" | "mac" | "simulator";

export type WidgetUsageTone = "healthy" | "warning" | "deficit";

export type WidgetUsageRing = {
  id: string;
  provider: WidgetUsageProvider;
  label: string;
  window: string;
  remainingPercent: number;
  expectedRemainingPercent?: number;
  tone: WidgetUsageTone;
  outlook?: string;
};

export type UsageWidgetSnapshot = {
  rings: WidgetUsageRing[];
  updatedAt?: number;
  signedOut?: boolean;
};
