import type { ComponentType, ReactNode } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CircleUserIcon,
  CircleXIcon,
  CopyIcon,
  CreditCardIcon,
  GitPullRequestIcon,
  LaptopIcon,
  LoaderCircleIcon,
  MessageSquareDiffIcon,
  MessagesSquareIcon,
  PanelLeftIcon,
  PlugIcon,
  PlusIcon,
  RocketIcon,
  SearchIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  UsersIcon,
} from "lucide-react";
import { LOGOS } from "@dorks/ui/logo";
import { Stage } from "../stageshow/kit/stage";
import { Window } from "../stageshow/kit/window";
import { Collapse } from "../stageshow/kit/motion/Collapse";
import { States } from "../stageshow/kit/motion/States";
import type { Act } from "../stageshow/kit/act";
import { VerificationScene, type SceneStep } from "./VerificationScene";
import "./features.css";

// The landing page's feature pictures (Sections.astro): each one a card the app really draws, rebuilt on Stageshow's stage with the
// app's copy, sizes and icons (apps/web: VerificationCard, hooks.ts's notice lines, SenderName, the model menu, the settings kit), and
// played once as it scrolls into view. 886 × 520 is the picture slot beside the copy at the page's widest; under 600px wide each has a
// compact design at a phone column's width.

const WIDE = { width: 886, height: 520 };
const COMPACT = { below: 560, width: 358, height: 440 };

/** The app's window with its sidebar folded: the lights, the sidebar toggle, back and forward, the chat's title. */
function AppWindow({ title, toolbar, children, className }: { title: string; toolbar?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Window
      className={"fs-window " + (className ?? "")}
      lead={
        <span className="fs-bar">
          <PanelLeftIcon className="fs-bar-icon" />
          <ArrowLeftIcon className="fs-bar-icon" />
          <ArrowRightIcon className="fs-bar-icon fs-bar-icon--off" />
          <span className="fs-bar-title">{title}</span>
        </span>
      }
      toolbar={toolbar}
    >
      {children}
    </Window>
  );
}

/** A notice in the thread (apps/web ChatBlock's Notice): an icon and a few muted words. */
function Notice({ icon: Icon, children }: { icon?: ComponentType<{ className?: string }>; children: ReactNode }) {
  return (
    <div className="fs-notice">
      {Icon && <Icon className="fs-notice-icon" />}
      <span>{children}</span>
    </div>
  );
}

/** Placeholder lines: what is under the story, never the story. */
function Lines({ widths }: { widths: number[] }) {
  return (
    <div className="fs-lines" aria-hidden>
      {widths.map((w, i) => (
        <span key={i} style={{ width: w + "%" }} />
      ))}
    </div>
  );
}

function Mark({ src, className }: { src: string; className?: string }) {
  return <img src={src} alt="" className={"fs-mark " + (className ?? "")} draggable={false} />;
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 1. Verification: the change against a scrubbed copy of production                                                             */

const STEPS = ["Prod data", "Checkout", "Setup", "Base", "Your change", "Traces", "Compare"] as const;
const DETAIL: Partial<Record<(typeof STEPS)[number], string>> = { Base: "600 requests", "Your change": "600 requests" };

type VerifyState = { steps: SceneStep[]; verified: boolean; took: string; pr: boolean };
const VERIFY_START: VerifyState = { steps: ["passed", "running", "pending", "pending", "pending", "pending", "pending"], verified: false, took: "4s", pr: false };
const VERIFY_DONE: VerifyState = { steps: STEPS.map(() => "passed"), verified: true, took: "3m 08s", pr: true };

async function verifyScript(a: Act<VerifyState>) {
  const times = ["12s", "41s", "1m 22s", "2m 05s", "2m 31s", "3m 08s"];
  for (let i = 1; i < STEPS.length; i++) {
    await a.wait(i === 1 ? 900 : i === 3 || i === 4 ? 1200 : 800);
    await a.set((s) => ({ steps: s.steps.map((st, k) => (k === i ? "passed" : k === i + 1 ? "running" : st)), took: times[i - 1]! }));
  }
  await a.wait(500);
  await a.set({ verified: true });
  await a.wait(900);
  await a.set({ pr: true });
}

const STEP_ICON: Record<SceneStep, { icon: ComponentType<{ className?: string }>; className: string }> = {
  pending: { icon: CircleDashedIcon, className: "fs-step-icon fs-step-icon--muted" },
  running: { icon: LoaderCircleIcon, className: "fs-step-icon fs-step-icon--muted fs-spin" },
  passed: { icon: CircleCheckIcon, className: "fs-step-icon fs-step-icon--passed" },
  skipped: { icon: CircleMinusIcon, className: "fs-step-icon fs-step-icon--muted" },
};

function VerificationCard({ s }: { s: VerifyState }) {
  const running = s.steps.findIndex((st) => st === "running");
  const current = running >= 0 ? running : STEPS.length - 1;
  return (
    <section className="fs-card fs-verify" aria-label="Verification">
      <div className="fs-rail">
        {s.verified ? (
          <span key="done" className="fs-rail-label fs-rail-label--ok fs-fade-in">
            Verified, no regressions
          </span>
        ) : (
          <span key="running" className="fs-rail-label">
            Verifying
          </span>
        )}
        <span className="fs-muted fs-tabular">4e1a2c9 → b7f03d1 · {s.took}</span>
      </div>
      <div className="fs-verify-grid">
        <div className="fs-verify-scene">
          <VerificationScene steps={s.steps} verified={s.verified} className="fs-scene" />
        </div>
        <ol className="fs-steps">
          {STEPS.map((label, i) => ({ label, i }))
            .reverse()
            .map(({ label, i }) => {
              const look = STEP_ICON[s.steps[i]!];
              return (
                <li key={label} className="fs-step">
                  <look.icon className={look.className} />
                  <span className={i === current ? "" : "fs-muted"}>{label}</span>
                  {DETAIL[label] && <span className="fs-step-detail fs-muted fs-tabular">{DETAIL[label]}</span>}
                </li>
              );
            })}
        </ol>
      </div>
    </section>
  );
}

export function VerifyShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill play="once" initial={VERIFY_START} poster={VERIFY_DONE} script={verifyScript} className="fs" fidelity="standard">
      {(s, _rect, layout) => (
        <AppWindow title="Speed up invoice search" className={"fs-window--" + layout + " fs-window--right"}>
          <div className="fs-thread">
            <p className="fs-text">Search uses the trigram index now. Checking it against production before I open the PR.</p>
            <VerificationCard s={s} />
            <Collapse open={s.pr} reveal="drop" from="below">
              <Notice icon={GitPullRequestIcon}>Opened PR #418</Notice>
            </Collapse>
            <Lines widths={[92, 78, 64]} />
          </div>
        </AppWindow>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 2. Awareness: what happens to the PR reaches the agent                                                                         */

type Item = { kind: "notice"; icon: ComponentType<{ className?: string }>; text: string } | { kind: "text"; text: string };
const EVENTS: Item[] = [
  { kind: "notice", icon: CircleXIcon, text: "CI failed on #421" },
  { kind: "text", text: "A test fixture still used the old column name. Fixed it and pushed." },
  { kind: "notice", icon: MessageSquareDiffIcon, text: "maya requested changes on #421" },
  { kind: "text", text: "Moved the export behind the billing permission, as she asked." },
  { kind: "notice", icon: CircleCheckIcon, text: "#421 is green and approved" },
  { kind: "notice", icon: RocketIcon, text: "#421 is live; checking it there" },
  { kind: "text", text: "Exported 2,400 invoices on production. No errors in the logs." },
];

type CountState = { shown: number };

async function eventsScript(a: Act<CountState>) {
  for (let i = 1; i <= EVENTS.length; i++) {
    await a.wait(i === 1 ? 400 : EVENTS[i - 1]!.kind === "notice" ? 1100 : 700);
    await a.set({ shown: i });
  }
}

/** A thread's items, each arriving at the bottom: a notice, or what the agent said. A notice after the agent's words starts a new turn. */
function Feed({ items, shown }: { items: Item[]; shown: number }) {
  return (
    <>
      {items.map((item, i) => (
        <Collapse key={i} open={i < shown} reveal="drop" from="below" className={item.kind === "notice" && i > 0 && items[i - 1]!.kind === "text" ? "fs-turn" : undefined}>
          {item.kind === "notice" ? <Notice icon={item.icon}>{item.text}</Notice> : <p className="fs-text">{item.text}</p>}
        </Collapse>
      ))}
    </>
  );
}

/** A running chat's message box: the text, then a row with + on the left and the model menu and Send on the right. */
function Composer({ hint, model }: { hint: string; model: ModelEntry }) {
  return (
    <div className="fs-composer">
      <div className="fs-composer-text fs-muted">{hint}</div>
      <div className="fs-composer-row">
        <span className="fs-icon-button">
          <PlusIcon />
        </span>
        <span className="fs-trigger fs-trigger--end">
          <TriggerLabel entry={model} />
          <ChevronDownIcon className="fs-trigger-caret" />
        </span>
        <span className="fs-send fs-send--idle">
          <ArrowUpIcon />
        </span>
      </div>
    </div>
  );
}

export function EventsShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill play="once" initial={{ shown: 0 }} poster={{ shown: EVENTS.length }} script={eventsScript} className="fs">
      {(s, _rect, layout) => (
        <AppWindow title="Add CSV export to invoices" className={"fs-window--" + layout + " fs-window--left"}>
          <div className="fs-thread fs-thread--feed">
            <Feed items={EVENTS} shown={s.shown} />
          </div>
          <div className="fs-dock">
            <Composer hint="Ask for changes" model={MODELS[1]!} />
          </div>
        </AppWindow>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 3. Team chat: teammates in one session                                                                                         */

const PEOPLE = {
  maya: { name: "Maya", initials: "M", color: "#f4c7a1", ink: "#7a3d10" },
  sam: { name: "Sam", initials: "S", color: "#b9d6f7", ink: "#123f73" },
  you: { name: "You", initials: "J", color: "#c9e7c4", ink: "#1f5a1a" },
};
type Person = keyof typeof PEOPLE;

function Avatar({ who, size = 16 }: { who: Person; size?: number }) {
  const p = PEOPLE[who];
  return (
    <span className="fs-avatar" style={{ width: size, height: size, background: p.color, color: p.ink, fontSize: size * 0.5 }} aria-label={p.name}>
      {p.initials}
    </span>
  );
}

type TeamItem = { kind: "user"; who: Person; text: string } | { kind: "text"; text: string } | { kind: "notice"; text: string };
const TEAM: TeamItem[] = [
  { kind: "user", who: "maya", text: "Can we keep the old webhooks running until July?" },
  { kind: "text", text: "Yes. Both versions can run side by side, routed by account." },
  { kind: "user", who: "sam", text: "I’ll take the cutover. Ping me when the PR is up." },
  { kind: "notice", text: "Opened PR #430" },
];

async function teamScript(a: Act<CountState>) {
  for (let i = 1; i <= TEAM.length; i++) {
    await a.wait(i === 1 ? 400 : 1300);
    await a.set({ shown: i });
  }
}

export function TeamShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill play="once" initial={{ shown: 0 }} poster={{ shown: TEAM.length }} script={teamScript} className="fs">
      {(s, _rect, layout) => (
        <AppWindow
          title="Move billing webhooks to v2"
          className={"fs-window--" + layout + " fs-window--right"}
          toolbar={
            <span className="fs-facepile" aria-label="In this chat">
              <Avatar who="maya" size={20} />
              <Avatar who="sam" size={20} />
              <Avatar who="you" size={20} />
            </span>
          }
        >
          <div className="fs-thread fs-thread--feed">
            {TEAM.map((item, i) => (
              <Collapse key={i} open={i < s.shown} reveal="drop" from="below">
                {item.kind === "user" ? (
                  <div className="fs-user">
                    <span className="fs-sender">
                      <Avatar who={item.who} />
                      {PEOPLE[item.who].name}
                    </span>
                    <div className="fs-bubble">{item.text}</div>
                  </div>
                ) : item.kind === "text" ? (
                  <p className="fs-text">{item.text}</p>
                ) : (
                  <Notice icon={GitPullRequestIcon}>{item.text}</Notice>
                )}
              </Collapse>
            ))}
          </div>
          <div className="fs-dock">
            <Composer hint="Message the chat" model={MODELS[0]!} />
          </div>
        </AppWindow>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 4. Any agent: the new session's model menu                                                                                     */

type ModelEntry = { key: string; name: string; logo: string; detail?: string; gpt?: boolean };
const MODELS: ModelEntry[] = [
  { key: "opus", name: "Claude Opus 5.5", logo: LOGOS.claude.light },
  { key: "sol", name: "GPT Sol 6.2", logo: LOGOS.openai.light, gpt: true },
  { key: "fable", name: "Fable 5.2", logo: LOGOS.claude.light },
  { key: "carbon", name: "Gemini Carbon", logo: LOGOS.antigravity.light, detail: "Medium" },
  { key: "neon", name: "Gemini Neon", logo: LOGOS.antigravity.light, detail: "Medium" },
  { key: "devin", name: "Devin", logo: LOGOS.devin.light },
  { key: "sonnet", name: "Sonnet 5.5", logo: LOGOS.claude.light },
  { key: "astra", name: "GPT Astra 6.2", logo: LOGOS.openai.light, gpt: true },
];

type ModelState = { open: boolean; model: "sol" | "opus" };

async function modelScript(a: Act<ModelState>) {
  await a.wait(600);
  await a.move("trigger");
  await a.wait(150);
  await a.click();
  await a.set({ open: true });
  await a.wait(800);
  await a.move("model-carbon", { duration: 650 });
  await a.wait(400);
  await a.move("model-devin", { duration: 420 });
  await a.wait(400);
  await a.move("model-opus", { duration: 700 });
  await a.wait(450);
  await a.click();
  await a.set({ open: false, model: "opus" });
  await a.wait(300);
  await a.move("rest");
}

/** The model menu's trigger label (apps/web ModelTriggerLabel): the agent's mark in grey and the model's name. */
function TriggerLabel({ entry }: { entry: ModelEntry }) {
  return (
    <span className="fs-trigger-label">
      <Mark src={entry.logo} className={"fs-mark--muted" + (entry.gpt ? " fs-mark--gpt" : "")} />
      {entry.name.replace(/^Claude /, "")}
    </span>
  );
}

/** The new session form (apps/web dorks.tsx): the message box, the compact bar under it, and the model menu opened from the bar. */
export function ModelShot() {
  return (
    <Stage
      {...WIDE}
      compact={COMPACT}
      fill
      play="once"
      initial={{ open: false, model: "sol" }}
      poster={{ open: true, model: "sol" }}
      script={modelScript}
      cursor={{ at: { wide: { x: 560, y: 300 }, compact: { x: 200, y: 300 } }, idle: 1400 }}
      className="fs"
    >
      {(s, _rect, layout) => (
        <>
          <AppWindow title="New session" className={"fs-window--" + layout + " fs-window--left"}>
            <span className="fs-brand-circle" aria-hidden />
            <div className="fs-new">
              <div className="fs-new-box">
                <span className="fs-icon-button fs-icon-button--round">
                  <PlusIcon />
                </span>
                <span className="fs-new-text">Move the invoice PDFs to the new renderer</span>
                <span className="fs-send">
                  <ArrowUpIcon />
                </span>
              </div>
              <div className="fs-new-bar">
                <span className="fs-chip">
                  <CloudIcon />
                  Cloud
                  <ChevronDownIcon className="fs-chip-caret" />
                </span>
                <span className="fs-chip fs-chip--repo">
                  acme/billing
                  <ChevronDownIcon className="fs-chip-caret" />
                </span>
                <span className="fs-new-end">
                  <span className="fs-trigger" data-target="trigger" data-cursor="pointer" data-open={s.open || undefined}>
                    <States align="end" value={s.model} states={{ sol: <TriggerLabel entry={MODELS[1]!} />, opus: <TriggerLabel entry={MODELS[0]!} /> }} />
                    <ChevronDownIcon className="fs-trigger-caret" />
                  </span>
                  <span className="fs-chip">
                    High
                    <ChevronDownIcon className="fs-chip-caret" />
                  </span>
                  <div className="fs-menu" data-show={s.open || undefined} role="menu" aria-label="Models">
                    <div className="fs-menu-search">
                      <SearchIcon />
                      <span className="fs-muted">Search all models…</span>
                    </div>
                    <div className="fs-menu-group">
                      <div className="fs-menu-heading">Models</div>
                      {MODELS.map((m) => (
                        <div key={m.key} className="fs-menu-item" data-target={"model-" + m.key} data-cursor="pointer" data-checked={m.key === s.model || undefined}>
                          <Mark src={m.logo} className={m.gpt ? "fs-mark--gpt" : undefined} />
                          <span className="fs-menu-name">
                            {m.name}
                            {m.detail && <span className="fs-muted"> {m.detail}</span>}
                          </span>
                          {m.key === s.model && <CheckIcon className="fs-menu-check" />}
                        </div>
                      ))}
                    </div>
                  </div>
                </span>
              </div>
            </div>
          </AppWindow>
          <span data-target="rest" className="fs-rest" data-layout={layout} />
        </>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 5. Your own plans and your own cloud: Settings › Connections, and the sandbox provider on Machine                             */

const NAV: { title: string; icon: ComponentType<{ className?: string }> }[][] = [
  [
    { title: "General", icon: SlidersHorizontalIcon },
    { title: "Account", icon: CircleUserIcon },
  ],
  [
    { title: "Organization", icon: UsersIcon },
    { title: "Billing", icon: CreditCardIcon },
    { title: "Connections", icon: PlugIcon },
    { title: "Sessions", icon: MessagesSquareIcon },
    { title: "Machine", icon: ServerIcon },
    { title: "This computer", icon: LaptopIcon },
    { title: "Verification", icon: CopyIcon },
  ],
];

function SettingsRow({ icon, label, description, action }: { icon?: ReactNode; label: string; description: string; action: string }) {
  return (
    <div className="fs-settings-row">
      {icon && <span className="fs-settings-icon">{icon}</span>}
      <span className="fs-settings-text">
        <span>{label}</span>
        <span className="fs-settings-description">{description}</span>
      </span>
      <span className="fs-button">{action}</span>
    </div>
  );
}

export function ConnectionsShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill className="fs">
      {(_s, _rect, layout) => (
        <>
          <Window
            className={"fs-window fs-window--settings fs-window--" + layout + " fs-window--right"}
            sidebarWidth={layout === "compact" ? 0 : 196}
            sidebar={
              layout === "compact" ? undefined : (
                <nav className="fs-settings-nav" aria-label="Settings">
                  {NAV.map((group, g) => (
                    <div key={g} className="fs-settings-nav-group">
                      <div className="fs-settings-nav-label">{g === 0 ? "Personal" : "Acme"}</div>
                      {group.map(({ title, icon: Icon }) => (
                        <div key={title} className="fs-settings-nav-item" data-active={title === "Connections" || undefined}>
                          <Icon className="fs-settings-nav-icon" />
                          {title}
                        </div>
                      ))}
                    </div>
                  ))}
                </nav>
              )
            }
          >
            <div className="fs-settings">
              <div className="fs-settings-title">Connections</div>
              <div className="fs-settings-group" aria-label="Provider connections">
                <SettingsRow icon={<Mark src={LOGOS.claude.light} />} label="Claude Code" description="Signed in" action="Manage" />
                <SettingsRow icon={<Mark src={LOGOS.codex.light} />} label="Codex" description="Signed in as sam@acme.dev" action="Manage" />
                <SettingsRow icon={<Mark src={LOGOS.antigravity.light} />} label="Antigravity" description="Signed in" action="Manage" />
                <SettingsRow icon={<Mark src={LOGOS.devin.light} />} label="Devin" description="Not signed in" action="Connect" />
              </div>
            </div>
          </Window>
          <div className="fs-settings-group fs-satellite" data-layout={layout} aria-label="Sandbox provider">
            <SettingsRow label="Boat" description="Connected" action="Disconnect" />
          </div>
        </>
      )}
    </Stage>
  );
}

export const SHOTS = { verify: VerifyShot, events: EventsShot, team: TeamShot, model: ModelShot, connections: ConnectionsShot };

/** One feature's picture, by name, for an Astro island. */
export function FeatureShot({ name }: { name: keyof typeof SHOTS }) {
  const Shot = SHOTS[name];
  return <Shot />;
}
