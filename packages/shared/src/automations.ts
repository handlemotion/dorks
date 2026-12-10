import { z } from "zod";

// Routines (docs/automations.md): instructions a dork runs on a schedule, or when something happens in a repository or in Sentry.
// A routine belongs to one dork (`dorkId`): each run wakes that dork with a message, and the dork manages its routines from chat with
// its job_* tools. The table, the API and these types keep their older name, automations. A routine with no dork is a leftover from
// before routines (an org with no dork yet): each run starts a session until a dork adopts it. These are the wire shapes shared by
// the server and the web client; the server validates for real.

/** Automations that start sessions, per org. Standing jobs have their own caps below and do not count here. */
export const MAX_AUTOMATIONS = 50;
export const MAX_TRIGGERS = 10;
export const MAX_AUTOMATION_NAME_CHARS = 60;
export const MAX_INSTRUCTIONS_CHARS = 20_000;
export const MAX_AUTHORS = 20;
/** Standing jobs (docs/automations.md, "Standing jobs"): at most this many automations wake one dork. */
export const MAX_JOBS_PER_DORK = 20;
/** At most this many standing jobs in one org, across its dorks. */
export const MAX_JOBS_PER_ORG = 200;
/** At most this many automatic job runs wake one dork in 24 hours; more are recorded as skipped. Deleting a job does not reset it. */
export const MAX_JOB_WAKES_PER_DAY = 48;
/**
 * Routines pause after this many days in which the owner wrote nothing to the dork (docs/research/dork-architecture-2026.md, §2
 * Proactivity): a dork nobody reads stops talking. The owner turns them back on from the dork's Details or by asking it.
 */
export const ROUTINE_SILENCE_DAYS = 14;
/**
 * At most this many unprompted messages from one dork in 24 hours: replies to its routines' wakes, counted since the owner last wrote
 * (writing to the dork resets it). Past it, routine wakes are skipped until the window frees up.
 */
export const MAX_UNPROMPTED_PER_DAY = 6;

const repoName = z
  .string()
  .trim()
  .regex(/^[\w.-]+\/[\w.-]+$/, "Choose a repository for every trigger.")
  .refine((r) => r.split("/").every((s) => s !== "." && s !== ".."), "Choose a repository for every trigger.");

/** How often a schedule fires. `weekdays` is Monday to Friday. */
export const SCHEDULE_EVERY = ["hour", "day", "weekdays", "week"] as const;
export type ScheduleEvery = (typeof SCHEDULE_EVERY)[number];

/** What happened in a repository. Comments are conversation comments on an issue or a pull request. */
export const GITHUB_EVENTS = ["pr_opened", "pr_pushed", "pr_merged", "issue_opened", "comment"] as const;
export type GithubEvent = (typeof GITHUB_EVENTS)[number];

const login = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/, "not a GitHub login");

export const scheduleTrigger = z.object({
  kind: z.literal("schedule"),
  every: z.enum(SCHEDULE_EVERY),
  /** `week` only: 0 Sunday … 6 Saturday. */
  day: z.number().int().min(0).max(6).default(1),
  /** `HH:MM`, 24h, in `timezone`. `hour` uses only the minutes. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:MM"),
  /** An IANA zone, `Europe/Berlin`. */
  timezone: z.string().min(1).max(64),
  /** The repository the session starts in (required: see `automationInput`). */
  repo: repoName.optional(),
  /** The branch the session starts from; absent: the default branch. */
  branch: z
    .string()
    .trim()
    .max(200)
    .regex(/^[^\s~^:?*[\\]*$/, "not a valid branch name")
    .optional(),
});
export type ScheduleTrigger = z.infer<typeof scheduleTrigger>;

/**
 * What happened in a Sentry project (docs/automations.md, "Sentry"): a new issue, an issue past a number of events in an hour (an error
 * storm that may mean downtime), or an uptime or cron monitor failing.
 */
export const SENTRY_EVENTS = ["sentry_issue", "sentry_spike", "sentry_monitor"] as const;
export type SentryEvent = (typeof SENTRY_EVENTS)[number];
export const MAX_SPIKE_THRESHOLD = 1_000_000;
export const DEFAULT_SPIKE_THRESHOLD = 100;

export const githubTrigger = z.object({
  kind: z.literal("github"),
  event: z.enum(GITHUB_EVENTS),
  repo: repoName,
  /** Only events by these logins (the PR's or issue's author, the comment's writer); empty: anyone. */
  authors: z.array(login).max(MAX_AUTHORS).default([]),
});
export type GithubTrigger = z.infer<typeof githubTrigger>;

export const sentryTrigger = z.object({
  kind: z.literal("sentry"),
  event: z.enum(SENTRY_EVENTS),
  /** The Sentry organization's slug; absent: the only organization the `sentry` plugin's token sees. */
  org: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,99}$/i, "not a Sentry organization")
    .optional(),
  /** The Sentry project's slug, in `org`. */
  project: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,99}$/i, "Choose a Sentry project for every Sentry trigger."),
  /** Only this environment (`production`); absent: every environment. */
  environment: z
    .string()
    .trim()
    .max(64)
    .regex(/^[^\s/]*$/, "not a valid environment name")
    .optional(),
  /** `sentry_spike` only: events in the last hour that make an issue a spike. */
  threshold: z.number().int().min(1, "A spike needs at least 1 event.").max(MAX_SPIKE_THRESHOLD).default(DEFAULT_SPIKE_THRESHOLD),
  /** The repository the session starts in: the code behind the project (required: see `automationInput`). */
  repo: repoName.optional(),
});
export type SentryTrigger = z.infer<typeof sentryTrigger>;

export const automationTrigger = z.discriminatedUnion("kind", [scheduleTrigger, githubTrigger, sentryTrigger]);
export type AutomationTrigger = z.infer<typeof automationTrigger>;

const automationFields = z.object({
  name: z.string().trim().min(1, "Name the automation.").max(MAX_AUTOMATION_NAME_CHARS, `Keep the name under ${MAX_AUTOMATION_NAME_CHARS} characters.`),
  enabled: z.boolean().default(true),
  triggers: z.array(automationTrigger).min(1, "Add a trigger.").max(MAX_TRIGGERS, `At most ${MAX_TRIGGERS} triggers.`),
  instructions: z.string().trim().min(1, "Write what the agent should do.").max(MAX_INSTRUCTIONS_CHARS, "The instructions are too long."),
  /** Claude's model and effort (one the agent reported); absent: the default a new session gets. */
  model: z.string().max(64).nullable().default(null),
  effort: z.string().max(16).nullable().default(null),
  /** The build sessions start on; null: the default build, else the base machine. */
  buildId: z.string().max(64).nullable().default(null),
});

// A run is a code session, which starts in a repository: every trigger names one.
export const automationInput = automationFields.refine((a) => a.triggers.every((t) => t.repo), { message: "Choose a repository for every trigger.", path: ["triggers"] });
export type AutomationInput = z.input<typeof automationInput>;
export type AutomationSpec = z.output<typeof automationInput>;

/** A session id (runtime_sessions.id): what `dorkId` names. */
export const dorkIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Choose a dork.");

/**
 * The target of a standing job: the dork (a session of the same org) each run wakes with a message instead of starting a session.
 * Null or absent: every run starts a session.
 */
export const automationTarget = z.object({ dorkId: dorkIdSchema.nullable().default(null) });
export type AutomationTarget = z.input<typeof automationTarget>;

/**
 * What the server validates: the definition and its target. A standing job works in its dork's own repository, so its schedules and
 * Sentry triggers may name none (repository events always do).
 */
export const automationDefinition = automationFields
  .extend(automationTarget.shape)
  .refine((a) => !!a.dorkId || a.triggers.every((t) => t.repo), { message: "Choose a repository for every trigger.", path: ["triggers"] });
export type AutomationDefinition = z.output<typeof automationDefinition>;

/** How a run started: its schedule, an event in a repository or a Sentry project, or the owner's Run now. */
export type AutomationRunSource = "schedule" | "manual" | GithubEvent | SentryEvent;
export type AutomationRunStatus = "started" | "failed" | "skipped";

export interface AutomationRunView {
  id: string;
  automationId: string;
  source: AutomationRunSource;
  /** One line on what started it: `#12 Fix the login form by @alice`. */
  summary: string;
  /** The pull request, issue or comment it is about. */
  url: string | null;
  repo: string | null;
  status: AutomationRunStatus;
  /** Why it failed or was skipped, written for a person. */
  error: string | null;
  /** The session it started, or the dork a standing job woke; null when none, or once it was deleted. */
  dork: { id: string; title: string; state: string; archived: boolean } | null;
  /** The teammate who ran it by hand on a team server (docs/cloud.md); absent for the local owner and for triggers. */
  by?: { id: string; name: string };
  createdAt: number;
}

/** One routine as the dork's job_* tools read it (the bridge op `job`). */
export interface JobLine {
  id: string;
  name: string;
  enabled: boolean;
  /** Suggested by the dork and waiting for the owner's Add on its card: it does not run until then. */
  suggested: boolean;
  triggers: AutomationTrigger[];
  /** The triggers in words: `every day at 09:00 (Europe/Berlin)`. */
  when: string;
  instructions: string;
  nextRunAt: number | null;
  /** Who made it: the dork with job_create, or the owner (the API, or Automations before routines). The dork manages both. */
  madeBy: JobMaker;
}

/** Who made a standing job. */
export type JobMaker = "owner" | "dork";

/**
 * A reply that says nothing (docs/research/always-on-agents.md): `(pass)` or `NOTHING NEW` alone. The app draws nothing for it, and a
 * turn that ends on one does not mark the chat unread.
 */
export const SILENT_REPLY = /^\s*(\(pass\)|NOTHING NEW)\s*$/;

/** What the bridge op `job` answers, per action. */
export type JobResult =
  | { action: "list"; jobs: JobLine[]; limit: number; wakesToday: number; wakeLimit: number; unpromptedToday?: number; unpromptedLimit?: number }
  | { action: "create" | "update"; job: JobLine }
  | { action: "delete"; id: string; name: string };

export interface AutomationView extends AutomationSpec {
  id: string;
  /** Suggested by its dork, waiting for the owner's Add or Dismiss (the routine card in the chat): it does not run until added. */
  suggested: boolean;
  /** Who made it: its dork (job_create), or the owner. */
  madeBy: JobMaker;
  /** A standing job's dork: each run wakes it instead of starting a session. Null: runs start sessions. */
  dorkId: string | null;
  /** That dork, while it exists. */
  dork: { id: string; title: string; state: string; archived: boolean } | null;
  /** When a schedule fires next; null without an active schedule. */
  nextRunAt: number | null;
  lastRun: AutomationRunView | null;
  /** Runs in the last 7 days. */
  recentRuns: number;
  /** Repositories its GitHub triggers (or Sentry projects its Sentry triggers, as `sentry:<project>`) cannot read, with why. */
  problems: { repo: string; message: string }[];
  /** Public repositories among its GitHub triggers: there, only events by listed people start runs. */
  publicRepos: string[];
  createdAt: number;
  updatedAt: number;
}
