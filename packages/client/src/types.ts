import type {
  AgentCommand,
  ArtifactCard,
  PlanId,
  AgentModelChoice,
  BuildRepo,
  BuildService,
  BuildVerification,
  ClientEvent,
  CommentPolicy,
  DictationSettings,
  DorkLocation,
  DorkMode,
  DorkState,
  LocalAvailability,
  MachineType,
  MacStage,
  ProviderUsageSnapshot,
  Resizing,
  RuntimeBilling,
  RuntimeUsageView,
  RunView,
  SelfChange,
  SessionPr,
  InputSaveChoice,
  VaultField,
  VaultKind,
  VaultScope,
} from "@dorks/shared";

export type { ArtifactCard, BrainArtifact, ProviderUsageSnapshot, UsageWindow, UsageWindowGroup } from "@dorks/shared";
export type { DictationGrant, DictationSettings } from "@dorks/shared";
export type { MacStage, RuntimeBilling, RuntimeCaps, RuntimeKind, RuntimeUsageView } from "@dorks/shared";

/** Settings' `mac` and `simulators`: whether new workers can use them, who pays, and why not when they cannot. */
export interface RuntimeAvailability {
  available: boolean;
  billing: RuntimeBilling | null;
  reason?: string;
}
export type { OpenedFile, WorkingChange, WorkingChanges, WorkspaceFile, WorkspaceGitStatus, WorkspaceRoot, WorkspaceTree } from "@dorks/shared";
export type { MergeMethod, MergeableState, PullRequestSection, PullRequestView, PullRequestFile, PullRequestComment, PullRequestChecks, PullRequestCheck, PullRequestPerson } from "@dorks/shared";
export type {
  AutomationInput,
  AutomationRunView,
  AutomationTarget,
  AutomationTrigger,
  AutomationView,
  GithubEvent,
  GithubTrigger,
  ScheduleEvery,
  ScheduleTrigger,
  SentryEvent,
  SentryTrigger,
} from "@dorks/shared";
export type { CloudAccount, CloudOrg, CloudPlaces, CloudServer, CloudSession, CloudStatus, CloudUser, PhonePairing, PhoneStatus } from "@dorks/shared";
export type {
  BuildView,
  BuildVarView,
  DraftView,
  RunView,
  BuildRepo,
  BuildService,
  BuildVerification,
  MachineType,
  McpServerView,
  McpServerInput,
  SkillView,
  SkillCandidate,
  SkillResolution,
} from "@dorks/shared";

/** `pi`: a dork whose brain runs in the cloud on Pi (no box, no repository), where the server offers it (`Settings.piAvailable`). */
export type Provider = "claude" | "codex" | "opencode" | "antigravity" | "devin" | "pi";

/** A message waiting for the agent's current turn to end (`POST /api/dorks/:id/queue`). */
export interface QueuedMessage {
  id: string;
  text: string;
  createdAt: number;
  /** The teammate who queued it on a team server (docs/cloud.md); absent for the local owner. */
  by?: Person;
}

/** A teammate, as the server names them in attribution and presence (docs/cloud.md). */
export interface Person {
  id: string;
  name: string;
}

/** Who this client is to the server (`GET /api/me`): the local owner, the single-owner phone, or a member of the server's team. */
export interface Me {
  kind: "local" | "phone" | "member";
  /** The member's dorks-cloud user id; null for the local owner. */
  id: string | null;
  name: string | null;
  email: string | null;
  role: "owner" | "admin" | "member";
  org: string | null;
  plan: PlanId | null;
  /** The organization this server belongs to; null before it is part of one. */
  serverOrg: string | null;
}

/** Why a dork waits on the owner: a secure input, access to their computer, a machine change to approve, or the agent's own word. */
export interface Attention {
  kind: "input" | "computer" | "build" | "agent";
  text: string;
}

/** The client-visible dork row. Box ids, session ids and secrets are never returned by the server. */
/** One message that matched a workspace search (GET /api/search, cloud only): an excerpt around the match and the spans that matched. */
export interface MessageHit {
  dorkId: string;
  /** "user": a person (or an automation) wrote it; "agent": the reply a turn ended on. */
  role: "user" | "agent";
  text: string;
  /** [start, end) offsets into `text` of the matched words. */
  highlights: [number, number][];
  at: number;
}

export interface Dork {
  id: string;
  title: string;
  repo: string;
  branch: string;
  provider: Provider;
  state: DorkState;
  /**
   * Why it is in `error` when the server knows, in plain words: its machine did not start (a Mac Namespace refused, a sandbox that never
   * came up), or its turn died and says what killed it ("ran out of memory during a typecheck"). Absent on older servers.
   */
  error?: string;
  archived: boolean;
  /** The Boat size the worker's box is on now, which can be above its build's size after a grow; absent on older servers and off Boat. */
  machineSize?: MachineType | null;
  /** A resize under way: the chat shows it as one quiet line, never an error. */
  resizing?: Resizing | null;
  /** Durable waits the worker is asleep on (timers, GitHub Actions runs, Run Cloud builds, peer workers). Absent when none, and on older servers. */
  waits?: import("@dorks/shared").DorkWait[];
  preview?: string;
  /** Dev servers the agent showed (its `preview_show` tool), oldest first; absent on older servers. */
  previews?: { port: number; url: string; title?: string }[];
  /** Screenshots the agent shared (its `screenshot_share` tool), oldest first; load one with `client.imageUrl(id)`. */
  images?: { id: string; caption?: string; width?: number; height?: number; createdAt: number }[];
  /** Documents and tables a pi dork's brain saved (its `artifact_save`), newest first; read one with `client.readArtifact`. Cloud only. */
  artifacts?: (ArtifactCard & { createdAt: number })[];
  prUrl?: string;
  /** The PR's state as the server's poller last saw it; absent before its first look and on older servers. */
  prState?: "open" | "merged" | "closed";
  /** Every pull request of the session the UI lists, oldest first, with the checks a merge set off while they run. Absent when none, and on older servers. */
  prs?: SessionPr[];
  /** True when the dork is waiting on the owner (a computer-access prompt, build approval, or other request). Absent on older servers. */
  needsAttention?: boolean;
  /** Why it waits on the owner, when it does: the request's own words. Absent on older servers. */
  attention?: Attention;
  /** What the agent says it is doing (a worker's `status_set`, docs/crew.md). Absent when it said nothing this turn. */
  statusNote?: string;
  /** The kind of task its model was picked for from its member's model roster (docs/roster.md): orchestrator, code, review, ... */
  rosterRole?: string;
  /** The runtime (claude, codex, antigravity) its guide prefers for that task, not connected when it started; absent: the guide was met. */
  rosterPrefers?: string;
  /** The agent finished a turn the owner has not read yet (on any device); `markRead` clears it. Absent on older servers. */
  unread?: boolean;
  /** Messages the owner queued for when the current turn ends, oldest first. Only on a single dork's read; absent on older servers. */
  queue?: QueuedMessage[];
  /** The slash commands and skills the agent last offered, for the composer's `/` menu. Only on a single dork's read; absent on older servers. */
  commands?: AgentCommand[];
  codexModel?: { model: string; effort: string };
  codexModelChoices?: { model: string; efforts: string[] }[];
  /** Claude: the model and effort chosen for this session (absent: the agent's default). */
  model?: string;
  effort?: string;
  /** Claude: fast mode on (only for a model that offers it). Absent on older servers. */
  fast?: boolean;
  /** What the agent confirmed it runs: the model from its init event (a full id), the effort it was started with. */
  agentModel?: string;
  agentEffort?: string;
  /** The models the agent offers this account, as it last reported them. */
  modelChoices?: AgentModelChoice[];
  /** Moved to another runtime (`provider`), which takes over with its next message: the model picker says so. Absent once it has. */
  switchPending?: boolean;
  /** The build its machine starts from (docs/builds.md); null: the base snapshot. Absent on older servers. */
  buildId?: string | null;
  /** Where it runs: a Linux sandbox (cloud), a Mac VM (docs/mac-workers.md), or the owner's computer (docs/local-dorks.md). Absent on older servers: cloud. */
  location?: DorkLocation;
  /** A Mac worker's VM on its way up (requesting, booting, installing, starting); absent once it is up, and for other workers. */
  macStage?: MacStage;
  /** code or nerd (docs/modes.md); a nerd plans and runs worker dorks instead of coding (docs/crew.md). Absent on older servers: code. */
  mode?: DorkMode;
  /**
   * The reader's primary dork (docs/modes.md, "Primary dork"): home opens it, and it alone messages first. On one dork in the list;
   * absent on the others and on older servers (`primaryDork` in @dorks/shared falls back to the oldest).
   */
  primary?: boolean;
  /** The coordinator that started this worker; null otherwise. Absent on older servers. */
  parentId?: string | null;
  /** A coordinator's emoji. */
  icon?: string;
  /** The seed its face is drawn from, when New dork picked one; absent: the face is drawn from `id`. Absent on older servers. */
  faceSeed?: string;
  /** What the dork set up for itself (docs/self-config.md), on an opened dork only: the owner's standing instructions for it. */
  instructions?: string;
  /** Its latest changes to its own setup, newest first, on an opened dork only. Absent when none, and on older servers. */
  selfChanges?: SelfChange[];
  /** The teammate who started it on a team server (docs/cloud.md); absent for the local owner, automations and older servers. */
  createdBy?: Person;
  /** In a Teams org: the teammates added to it besides `createdBy` (docs/cloud.md). Absent elsewhere and on older servers. */
  people?: Person[];
  lastActivityAt: number;
  createdAt: number;
}

export interface CreateDorkInput {
  /** owner/name; optional for a setup session and in nerd mode. */
  repo?: string;
  /** The build to start from; null: the base machine; omitted: the default build, else the base machine. */
  buildId?: string | null;
  /** A machine-setup session for `buildId`: no repo needed, and the build needs no image yet. */
  setup?: boolean;
  /** code (default) or nerd (docs/modes.md). Only code needs a repo. */
  mode?: DorkMode;
  /** One emoji for a coordinator, shown in the sidebar. */
  icon?: string;
  message: string;
  title?: string;
  provider?: Provider;
  /** Claude: one of `Settings.claudeModels` (omit for the default), and one of its efforts. */
  model?: string;
  effort?: string;
  /** Claude: fast mode, for a model that offers it. */
  fast?: boolean;
  /** The seed of the face New dork previewed (a short URL-safe string): the dork keeps it, so its avatar is the one shown. */
  faceSeed?: string;
  /**
   * cloud (Linux, the default), mac (a Namespace macOS VM, when `Settings.mac.available`; docs/mac-workers.md) or local (the owner's
   * computer, when `Settings.local.available`; docs/local-dorks.md).
   */
  location?: DorkLocation;
  /** One of the member's own dorks: the session starts as its worker (listed under it, its turns reported to it; docs/crew.md). */
  parentId?: string;
}

/** Whose subscription a team member's Codex sessions use: the team's, or their own. Claude Code is always their own. */
export type AgentSource = "shared" | "personal";
/** `personal`: a call about the reader's own subscriptions (their personal workspace's), made from a team. */
export type AccountScope = "personal" | undefined;

/** Settings' `accounts` (a team on the Worker). */
export interface AgentAccounts {
  team: { codexAccount: Settings["codexAccount"]; codexSignIn: CodexSignIn | null };
  own: {
    claudeToken: boolean;
    codexAccount: Settings["codexAccount"];
    codexSignIn: CodexSignIn | null;
    antigravityToken: boolean;
    antigravitySignIn: AntigravitySignIn | null;
    devinReady: boolean;
  };
  use: { codex: AgentSource };
}

/** Plain values and booleans only: the server never returns a secret. */
export interface Settings {
  claudeToken: boolean;
  /** Antigravity is signed in with Google (agy's token, stored encrypted). */
  antigravityToken?: boolean;
  /** Antigravity's Google sign-in is offered. False only on older Workers, where a team ran Antigravity on a Gemini API key alone. Absent: offered. */
  antigravityAvailable?: boolean;
  /** Devin is offered (a cloud workspace: the reader's own login). Ready means the reader has a CLI sign-in saved. */
  devinAvailable?: boolean;
  devinReady?: boolean;
  /** A dork can run on Pi here: its brain in the cloud, on its member's own model credential, with no box or repository. Absent: not offered. */
  piAvailable?: boolean;
  /**
   * Dictation (docs/dictation.md): the speech-to-text provider and what the reader's next recording runs on
   * (`via`). Absent: not offered (a local server, an older Worker).
   */
  dictation?: DictationSettings;
  /** Antigravity can start: signed in with Google (a personal workspace), or a Gemini API key. */
  antigravityReady?: boolean;
  /** Antigravity's Google sign-in while not signed in; null once it is. */
  antigravitySignIn?: AntigravitySignIn | null;
  /** Codex runs in the cloud here. False while hosted Codex is off (until OpenAI approves Sign in with ChatGPT): the pickers hide Codex outside local workers. Absent: on. */
  codexHosted?: boolean;
  /** A Claude Code worker may start without `claudeToken`: it asks its member for their own token in its thread (Dorks Cloud). */
  claudeInThread?: boolean;
  /** The ChatGPT account Dorks' own Codex sign-in uses (kept by the Codex CLI on the server's computer); null when signed out. */
  codexAccount?: { email: string | null; plan: string | null } | null;
  /** Codex's ChatGPT sign-in while not signed in; null once it is. */
  codexSignIn?: CodexSignIn | null;
  /** The models Antigravity offers the signed-in plan (`agy models`), for a new session's menu. */
  antigravityModels?: AgentModelChoice[];
  /** The models the ChatGPT plan offered the last Codex session, for a new session's menu; empty until one has run. */
  codexModels?: AgentModelChoice[];
  /**
   * A team on the Worker. Its shared subscriptions (Claude Code and Codex, connected by an owner or admin), the reader's own (their
   * personal workspace's connections, every agent), and which one the reader's sessions use for each shared agent. The agent fields
   * above are what the reader's sessions use. Absent in a personal workspace, which has only its own.
   */
  accounts?: AgentAccounts;
  boatKey: boolean;
  /** `problem`: why GitHub did not connect by itself (the GitHub CLI is missing or signed out). */
  github: { configured: boolean; login?: string | null; problem?: string };
  /** Connecting Boat with the Boat CLI's login while no key is saved; null once one is, or with simulated sandboxes. Absent on older servers. */
  boatSignIn?: BoatSignIn | null;
  /**
   * A Dorks Teams org on the Worker: Sign in with Boat (Boat's OAuth, the Worker's `/api/boat/sign-in`). `available` when the Worker
   * has Boat's OAuth app, `connected` once the team signed in, `keySaved` when a pasted key is saved too (`boatKey` is either one).
   * Absent elsewhere (a local server, Dorks Cloud, older Workers).
   */
  boatOAuth?: {
    available: boolean;
    connected: boolean;
    keySaved?: boolean;
    /** The last refresh of the sign-in that failed while it stayed connected (Boat down, a timeout): when, and what Boat answered. */
    lastFailure?: { at: number; reason: string } | null;
    /** Boat refused the sign-in itself (invalid_grant), so it was disconnected: when, and Boat's reason. Cleared by connecting again. */
    revoked?: { at: number; reason: string } | null;
  } | null;
  /** The workspace's own Namespace token is saved (Mac workers, docs/mac-workers.md). Absent on older servers. */
  namespaceKey?: boolean;
  /** The workspace's own Run Cloud key is saved (Linux workers' iOS simulators). Absent on older servers. */
  runcloudKey?: boolean;
  /** Whether new workers can run on a Mac, and on whose account. Absent on older servers and local ones. */
  mac?: RuntimeAvailability;
  /** Whether Linux workers can lease an iOS simulator, and on whose account. */
  simulators?: RuntimeAvailability;
  boatOrg: string | null;
  baseSnapshotId: string | null;
  sleepMinutes: number;
  commentPolicy: CommentPolicy;
  /** New Claude sessions start in Code Mode; absent on older servers. */
  claudeCodeMode?: boolean;
  /** Every session may use this computer without asking (docs/local-access.md); absent on older servers. */
  localAlwaysAllow?: boolean;
  /** `boat` or `sim`; absent on older servers. */
  boxProvider?: string;
  /** Whether this client may start sessions on the server's computer (docs/local-dorks.md); never for a relayed client. Absent on older servers. */
  local?: LocalAvailability;
  /** This workspace's plan (`local` is Dorks Free). Absent on older servers. */
  plan?: PlanId;
  /** The models a Claude agent last reported (empty before any session started); what a new session can choose from. */
  claudeModels?: AgentModelChoice[];
  /** The build new sessions start on; null: the base snapshot. */
  defaultBuildId?: string | null;
}

/** The projects the `sentry` plugin's token sees, in every organization, for a Sentry trigger; `error` when Sentry is not connected or cannot be read. */
export interface SentryProjects {
  projects: { org: string; slug: string; name: string; platform: string | null }[];
  error?: string;
}

export interface BuildInput {
  name?: string;
  machineType?: MachineType;
  setupScript?: string;
  repos?: BuildRepo[];
  services?: BuildService[];
  /** The Verification (servers that have one); null removes it. */
  previewEnv?: BuildVerification | null;
  /** Rebuild the image by itself when merged pull requests change setup files (servers that do). */
  autoRefresh?: boolean;
  /** Move a worker to a bigger machine when it runs short of memory, and back when it sleeps (servers that resize). */
  growOnDemand?: boolean;
  /** The largest size a worker may grow to; null: one size above the build's. */
  maxMachineType?: MachineType | null;
}

/** `GET /api/dorks/:id/machine`: the size the worker's box is on, how far it may grow, what each size cost and the resizes so far (newest first). */
export interface DorkMachine {
  size: MachineType | null;
  max: MachineType | null;
  usage: { size: MachineType; seconds: number; dollars: number }[];
  resizes: { at: number; from: MachineType; to: MachineType; direction: "grow" | "shrink"; reason: string; ok: boolean; ms?: number }[];
}

export interface BuildVarInput {
  /** Omit to keep the stored value (to change a flag only). */
  value?: string;
  secret?: boolean;
  buildTime?: boolean;
}

export interface RunLog {
  text: string;
  /** Byte offset to ask from next. */
  next: number;
  done: boolean;
  run: RunView;
}

/** Any subset. Token fields are write-only; an empty string clears one. */
export interface SettingsPatch {
  boatKey?: string;
  /** A Namespace token (`nsc token create`) for Mac workers; "" disconnects. */
  namespaceToken?: string;
  /** Namespace's region for Mac workers (us, eu); "" is us. */
  namespaceRegion?: string;
  /** A Run Cloud API key for Linux workers' simulators; "" disconnects. */
  runcloudKey?: string;
  boatOrg?: string;
  claudeToken?: string;
  /** "" signs Antigravity out. */
  antigravityToken?: string;
  /** Write-only contents of the official Devin CLI credentials.toml. Empty disconnects the account. */
  devinCredentials?: string;
  baseSnapshotId?: string;
  /** New Claude sessions start in Code Mode; sessions already started keep what they had. */
  claudeCodeMode?: boolean;
  /** Every session may use this computer without asking. Off: each session asks once again; sessions already allowed stay allowed. */
  localAlwaysAllow?: boolean;
}

/**
 * Boat sign-in with the Boat CLI on the owner's computer: `unavailable` (no CLI: paste a key in Settings), `checking`,
 * `signed_out` (one Sign in press), `signing_in` (finish in the browser at `url`), `connecting` (making Dorks' key), `failed`.
 */
export interface BoatSignIn {
  state: "unavailable" | "checking" | "signed_out" | "signing_in" | "connecting" | "failed";
  url?: string;
  userCode?: string;
  expiresAt?: string;
  error?: string;
}

/**
 * Antigravity's Google sign-in, run by the agy CLI on the server's computer: `signed_out` (one Sign in press), `installing` (Dorks
 * is downloading agy), `signing_in` (approve in the browser at `url`), `failed`.
 */
export interface AntigravitySignIn {
  state: "signed_out" | "installing" | "signing_in" | "failed";
  url?: string;
  error?: string;
  /**
   * The sign-in runs away from this browser (a cloud org: agy signs in inside a Boat sandbox), so Google's localhost redirect never
   * loads here: the address the browser ends on is always pasted (finishAntigravitySignIn).
   */
  remote?: boolean;
}

/** Codex's ChatGPT sign-in, run by the Codex CLI on the server's computer: `signed_out`, `signing_in` (approve at `url`), `failed`. */
/** What a connect flow can make (dorks-cloud src/runtime/connect.ts, docs/connect.md). */
export type ConnectProvider = "namespace" | "runcloud";

/** How a connect flow on the reader's Mac is going: where it is, never the credential. */
export interface ConnectFlow {
  id: string;
  provider: ConnectProvider;
  status: "running" | "waiting" | "done" | "failed";
  step: string;
  error?: string;
}

export interface CodexSignIn {
  state: "signed_out" | "signing_in" | "failed";
  url?: string;
  /** Device code sign-in (for a browser on another computer): the one-time code to enter at `url`. */
  userCode?: string;
  error?: string;
}

/** A role in a Dorks Cloud organization; Better Auth may send a comma list, whose strongest counts. */
export type CloudRole = "owner" | "admin" | "member";

/** A member of an organization (Better Auth `get-full-organization`). */
export interface CloudMember {
  id: string;
  userId: string;
  role: string;
  user: { id: string; name: string; email: string; image?: string | null };
}

/** An invitation: to an org you manage (its pending invitations), or to you (`list-user-invitations`, `get-invitation`). */
export interface CloudInvitation {
  id: string;
  email: string;
  role: string;
  status: "pending" | "accepted" | "rejected" | "canceled" | string;
  organizationId: string;
  organizationName?: string;
  inviterEmail?: string;
  expiresAt: string | number;
}

/** An organization with its members and invitations (`GET /api/cloud/auth/organization/get-full-organization`). */
export interface CloudOrgDetail {
  id: string;
  name: string;
  slug: string | null;
  logo: string | null;
  members: CloudMember[];
  invitations: CloudInvitation[];
}

/** The organization actions the UI posts through its server (Better Auth's `/api/auth/organization/*`). */
export type CloudOrgAction = "invite-member" | "cancel-invitation" | "accept-invitation" | "reject-invitation" | "update-member-role" | "remove-member" | "leave" | "update" | "delete";

/** A Dorks Teams trial (dorks-cloud src/entitlements.ts): 14 days, card required, on the org's first checkout. */
export type CloudTrial = { kind: "teams_days"; endsAt: number | null };

/** The monthly allowance for production-like testing on Dorks Teams: spans and error events sent to Dorks' Sentry, and hosted data (Dorks' Neon). */
export interface VerificationLimits {
  spans: number;
  errors: number;
  hostedStorageGb: number;
  hostedComputeCuHours: number;
}

/**
 * `GET /api/cloud/orgs/:id/entitlements`: what the org's plan allows, from Dorks Cloud. `periodEnd` (epoch ms) is null without a
 * subscription; `prodlike` is the monthly allowance for production-like testing (zeros on Dorks Free).
 */
export interface CloudEntitlements {
  plan: PlanId;
  memberLimit: number;
  members: number;
  orgRuntime: boolean;
  periodEnd: number | null;
  trial: CloudTrial | null;
  prodlike: VerificationLimits;
  /** @deprecated The retired Dorks Cloud plan's; always off (false, 0) for older apps. */
  cloudCredit?: boolean;
  /** @deprecated Always 0. */
  includedMinutes?: number;
  /** @deprecated Always 0. */
  usedMinutes?: number;
  /** @deprecated Always off. */
  overage?: { enabled: boolean; capCents: number; spentCents: number };
  /** @deprecated Always 0. */
  maxConcurrentSandboxes?: number;
}

/** Local access (docs/local-access.md): whether agents may ask to use this computer. */
export interface LocalAccess {
  enabled: boolean;
}

/** The owner's answer to a session's first request: `session` allows this session, `always` every session (`localAlwaysAllow`). */
export type LocalDecision = { decision: "session" | "always" | "deny" };
/** The owner's answer to a dork's request to change its own setup (docs/self-config.md): Allow once, Always allow or Deny. */
export type ApprovalAnswer = { decision: "once" | "always" | "deny" };

/** The owner's answer to an agent's secure-input request (docs/secure-inputs.md): the values, or a dismissal. */
export type InputAnswer = { values: Record<string, string>; save?: InputSaveChoice } | { dismiss: true };

/** The owner's answer on an agent's vault card (docs/vault.md): every use, save or delete is asked. */
export type VaultAnswer = { allow: boolean };

/** A new vault item (Settings › Vault): the values are sent once and never come back. */
export type VaultItemInput = { scope: VaultScope; kind: VaultKind; title: string; name?: string; url?: string | null; fields?: VaultField[]; values: Record<string, string> };
/** A change to one: values given replace theirs, the rest stay. */
export type VaultItemPatch = { title?: string; url?: string | null; values?: Record<string, string> };

/** The "Prepare Boat" build of the base snapshot (`GET /api/snapshot`, docs/architecture.md "Base snapshot"). */
export interface SnapshotStatus {
  /** none: never built. building: running. failed: the last attempt failed (the previous good snapshot, if any, is still in use). ready: built. */
  state: "none" | "building" | "ready" | "failed";
  /** The saved snapshot this app last built, or null. */
  snapshot: string | null;
  /** True when sandboxes start from `snapshot` (it is `settings.baseSnapshotId`); false when the name was entered by hand. */
  managed: boolean;
  /** Built from an older bridge or installer than this app carries: rebuild to update. */
  stale: boolean;
  step: "prepare" | "create" | "start" | "upload" | "install" | "save" | "finish" | null;
  stepIndex: number;
  stepCount: number;
  /** What the running step is doing, in words. */
  message: string | null;
  /** Why the last attempt failed, written for the user. */
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  builtBundleId: string | null;
  currentBundleId: string | null;
  canBuild: boolean;
  cannotBuildReason: string | null;
}

export interface EventsPage {
  events: ClientEvent[];
  hasMore: boolean;
  /** Cloud's newest page can resume directly in S2 after this record. */
  resume?: { seq: number; bseq: number };
}

/** One message of the `/api/live` stream. They are invalidations, not payloads: refetch what they name. */
export type LiveMessage =
  | { t: "hello"; now: number }
  | { t: "dorks" }
  | { t: "dork"; dorkId: string }
  /** The transcript advanced to `seq`. `events`: the rows that changed, from the first one on (a local server sends them when they fit); without them, read the tail. */
  | { t: "events"; dorkId: string; seq: number; events?: ClientEvent[] }
  | { t: "subscriptions"; dorkId: string }
  | { t: "comments"; dorkId: string }
  | { t: "settings" }
  | { t: "snapshot" }
  | { t: "builds" }
  | { t: "build"; buildId: string }
  | { t: "automations" }
  /** Who is looking at a dork now (docs/cloud.md, "Presence"); sent after `hello` for every dork with viewers, then on each change. */
  | { t: "presence"; dorkId: string; viewers: Person[] };

export interface PrRefInput {
  repo: string;
  number: number;
}

/**
 * How the GitHub connection stands: `ok`; `not_connected`; `gh_missing` / `gh_logged_out` (the GitHub CLI is not installed, or
 * not signed in); `rejected` (GitHub refused its token); `unreachable`.
 */
export type GithubAuthState = "ok" | "not_connected" | "gh_missing" | "gh_logged_out" | "rejected" | "unreachable";

/** `GET /api/github/repos`: the GitHub CLI login's user (null without one), its organizations, and its repositories (`owner/name`). */
export interface GithubRepos {
  login: string | null;
  orgs: string[];
  repos: string[];
  auth: {
    state: GithubAuthState;
    /** `gh`: the GitHub CLI's login; `env`: `GH_TOKEN` in the server's environment (development). */
    source: "gh" | "env" | null;
    /** OAuth scopes Dorks needs that the login lacks: `read:org` (lists organizations), `workflow` (pushes CI files). */
    missingScopes: string[];
  };
}

/**
 * `GET /api/github` (cloud orgs only, on the dorks-cloud Worker): the Dorks Agents GitHub App's installations linked to the org.
 * `configured` is false when the Worker has no App; `manageUrl` is GitHub's settings page for an installation (add repositories).
 */
export interface GithubConnection {
  configured: boolean;
  app: string | null;
  installations: { id: number; account: string; accountType: string | null; suspended: boolean; manageUrl?: string }[];
  /** In a personal cloud workspace, the GitHub login used by its sessions. */
  memberAccount?: string | null;
}

/** `GET /api/usage`: a part is missing when its credential is not set or no reading has been captured yet. `used` is 0..1, times are epoch ms. */
export interface Usage {
  claude?: ProviderUsageSnapshot;
  /** Antigravity's Google AI plan: Gemini models' 5-hour and weekly limits, plus third-party model groups in `extra`. */
  google?: ProviderUsageSnapshot;
  /** Which subscriptions are connected for this member, even before a first live reading arrives. */
  connected?: { claude?: boolean; google?: boolean };
  /** Boat: included machine time this period (hours), running sandboxes and starts against their limits, the wallet (dollars), why starts are refused. */
  cloud?: {
    usedHours?: number;
    includedHours?: number;
    periodEnd?: number;
    sandboxes?: UsageCount;
    startsHour?: UsageCount;
    startsDay?: UsageCount;
    walletDollars?: number;
    blocked?: string;
  };
  /** The reader's Mac worker and simulator minutes this month (cloud only), once the workspace can use either. */
  runtimes?: RuntimeUsageView;
}
export interface UsageCount {
  used: number;
  limit: number;
}

/**
 * The Verification for a Worker-run org (dorks-cloud src/prodlike/setup.ts). The org's part (`GET /api/prodlike/data`, Settings ›
 * Verification): where the masked copies are kept (hosted by Dorks in a region, or the team's own Neon), the allowance, the nightly
 * refresh. Production itself is each build's (`BuildProductionView`, the build's page).
 */
export type VerificationStrategy = "keep" | "email" | "name" | "phone" | "address" | "ip" | "date" | "hash" | "redact" | "null";
export interface VerificationColumn {
  schema: string;
  table: string;
  column: string;
  type: string;
  nullable: boolean;
  strategy: VerificationStrategy;
  reason: string;
  flagged: boolean;
  approved: boolean;
}
/** One copy of a build's production: masked, checked, then its sessions' parent. */
export interface VerificationCopy {
  id: string;
  state: "queued" | "running" | "ready" | "failed";
  trigger: "setup" | "manual" | "automation";
  branch: string | null;
  stats: { tables: number; columns: number; masked: number; ms: number; warnings: string[] } | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}
export interface VerificationView {
  allowed: boolean;
  plan: string;
  mode: "connect" | "hosted" | null;
  neon: { connected: boolean; method: "oauth" | "api_key" | null; oauthAvailable: boolean; connectedAt: number | null };
  hosted: {
    available: boolean;
    region: string | null;
    projectId: string | null;
    usage: { computeHours: number; storageGbMonths: number; cents: number; since: number } | null;
  };
  /** How many builds have a production database. */
  productions: number;
  refresh: { automationId: string; enabled: boolean; nextRunAt: number | null; schedule: string } | null;
  sessionsWithBranches: number;
  /** This month's allowance (Dorks Teams); absent from older clouds. */
  allowance?: VerificationAllowance;
}

/**
 * A build's production database (`GET /api/prodlike/data/build/:id`). state: none (not given), awaiting (a session's secure form asks
 * for it), copying, ready (sessions branch from its masked copy), failed (the last copy's `error`; sessions keep the copy they had).
 * A URL source shows only its host.
 */
export interface BuildProductionView {
  buildId: string;
  state: "none" | "awaiting" | "copying" | "ready" | "failed";
  error: string | null;
  mode: "connect" | "hosted" | null;
  region: string | null;
  source: { kind: "neon"; projectId: string; branchId: string; database: string } | { kind: "url"; host: string } | null;
  parent: { branchId: string; name: string; builtAt: number } | null;
  copies: VerificationCopy[];
  rules: { columns: VerificationColumn[]; masked: number; flagged: number; reviewedBy: string | null; reviewedAt: number | null; strategies: Record<VerificationStrategy, string> } | null;
  awaitingUrl: { sessionId: string; requestId: string } | null;
  sessionsWithBranches: number;
}

/** Used of the limit, this month. */
export interface VerificationMeter {
  used: number;
  limit: number;
}

/**
 * The production-like testing allowance this month (UTC), on the setup and traces views: spans and error events sent to Dorks' Sentry, and,
 * when Dorks hosts the org's Neon data, its storage and compute. Read hourly, so it lags up to an hour. Past a limit that part pauses
 * until `resetsAt`; `paused` says what is paused, as sentences to show as they are.
 */
export interface VerificationAllowance {
  since: number;
  resetsAt: number;
  spans: VerificationMeter;
  errors: VerificationMeter;
  hosted: { storageGb: VerificationMeter; computeCuHours: VerificationMeter } | null;
  paused: { traces: string | null; data: string | null };
}
export interface VerificationNeonProject {
  id: string;
  name: string;
  region: string | null;
  orgId: string | null;
  orgName: string | null;
  createdAt: string | null;
  copy: boolean;
}

/**
 * The member's own settings, the same for all their dorks (`GET/PUT /api/member-settings`, Settings › General). `autoResolveHours`
 * (docs/crew.md, "Finished workers"): how long a settled worker with nothing open waits before its dork marks it done (a worker whose
 * PRs all merged or closed is done at once); 0: never.
 */
export interface MemberSettings {
  autoResolveHours: number;
}
