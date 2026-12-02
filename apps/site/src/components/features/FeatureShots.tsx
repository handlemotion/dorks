import type { ComponentType, ReactNode } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CircleXIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  MessageSquareDiffIcon,
  PanelLeftIcon,
  PlusIcon,
  UserPlusIcon,
} from "lucide-react";
import { DORKS_MARK_PATH, LOGOS } from "@dorks/ui/logo";
import { Stage } from "../stageshow/kit/stage";
import { Window } from "../stageshow/kit/window";
import { Collapse } from "../stageshow/kit/motion/Collapse";
import type { Act } from "../stageshow/kit/act";
import { VerificationScene, type SceneStep } from "./VerificationScene";
import "./features.css";

// The landing page's feature pictures (Sections.astro), each built from what the app really draws, with its copy, sizes and icons
// (apps/web: VerificationCard, hooks.ts's notice lines, ShipCard, SenderName and ChatPeople, the settings kit), played once as it
// scrolls into view. Only the first sits in an app window; the others are the thread or the rows on their own, and the agents' marks
// turn in rings. 886 × 520 is the picture slot beside the copy at the page's widest; under 560px wide each has a compact design at a
// phone column's width.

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
/* 2. Awareness: what happens to the PR reaches the agent, through to the ship card                                               */

type Item = { kind: "notice"; icon: ComponentType<{ className?: string }>; text: string } | { kind: "text"; text: string } | { kind: "user"; text: string };

// What was said before the PR opened: on screen from the start, scrolled up and faded as the events arrive under it.
const HISTORY: Item[] = [
  { kind: "user", text: "Add a CSV export to the invoices page" },
  { kind: "text", text: "Added Export to the invoices toolbar. It streams rows, so large accounts don’t time out." },
  { kind: "notice", icon: GitPullRequestIcon, text: "Opened PR #421" },
];

const EVENTS: Item[] = [
  { kind: "notice", icon: CircleXIcon, text: "CI failed on #421" },
  { kind: "text", text: "A test fixture still used the old column name. Fixed it and pushed." },
  { kind: "notice", icon: MessageSquareDiffIcon, text: "maya requested changes on #421" },
  { kind: "text", text: "Moved the export behind the billing permission, as she asked." },
  { kind: "notice", icon: CircleCheckIcon, text: "#421 is green and approved" },
];

type ShipStep = "none" | "ci" | "deploy" | "verify" | "done";
type EventsState = { shown: number; ship: ShipStep };
const SHIP_ORDER: ShipStep[] = ["none", "ci", "deploy", "verify", "done"];

async function eventsScript(a: Act<EventsState>) {
  for (let i = 1; i <= EVENTS.length; i++) {
    await a.wait(i === 1 ? 500 : EVENTS[i - 1]!.kind === "notice" ? 1300 : 900);
    await a.set({ shown: i });
  }
  for (const step of SHIP_ORDER.slice(1)) {
    await a.wait(step === "ci" ? 1000 : step === "done" ? 1500 : 1200);
    await a.set({ ship: step });
  }
}

/** One item of a thread: a teammate's bubble, the agent's words, or a notice. */
function ThreadItem({ item }: { item: Item }) {
  if (item.kind === "user") return <div className="fs-bubble fs-bubble--end">{item.text}</div>;
  if (item.kind === "text") return <p className="fs-text">{item.text}</p>;
  return <Notice icon={item.icon}>{item.text}</Notice>;
}

type ShipStage = { name: string; state: SceneStep; time?: string };

/** The ship card (apps/web ShipCard): the headline, the merge commit, the live host and the time over one 28px row per stage. */
function ShipCard({ step }: { step: ShipStep }) {
  const at = SHIP_ORDER.indexOf(step);
  const state = (n: number): SceneStep => (at > n ? "passed" : at === n ? "running" : "pending");
  const stages: ShipStage[] = [
    { name: "CI", state: state(1), time: at > 1 ? "2m 41s" : undefined },
    { name: "production", state: state(2), time: at > 2 ? "48s" : undefined },
    { name: "Verify on production", state: state(3) },
  ];
  const done = step === "done";
  return (
    <section className="fs-ship" aria-label={done ? "Shipped #421" : "Shipping #421"}>
      <p className="fs-ship-head">
        {done ? (
          <span key="done" className="fs-fade-in">
            Shipped #421
          </span>
        ) : (
          <span key="shipping">Shipping #421</span>
        )}
        <span className="fs-ship-meta fs-tabular">
          <span className="fs-mono">9f3c2e1</span>
          {at > 2 && (
            <span className="fs-host fs-fade-in">
              billing.acme.dev
              <ExternalLinkIcon />
            </span>
          )}
          <span aria-hidden>·</span>
          <span>{done ? "5m 02s" : at > 2 ? "3m 40s" : at > 1 ? "2m 44s" : "12s"}</span>
        </span>
      </p>
      <ul className="fs-ship-stages">
        {stages.map((s) => {
          const look = STEP_ICON[s.state];
          return (
            <li key={s.name} className="fs-ship-stage">
              <look.icon className={look.className} />
              <span className={s.state === "pending" ? "fs-muted" : undefined}>{s.name}</span>
              {s.time && <span className="fs-ship-time fs-muted fs-tabular fs-fade-in">{s.time}</span>}
            </li>
          );
        })}
      </ul>
      <Collapse open={done} reveal="drop" from="below">
        <p className="fs-ship-note">Exported 2,400 invoices on production. No errors in the logs.</p>
      </Collapse>
    </section>
  );
}

export function EventsShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill play="once" initial={{ shown: 0, ship: "none" }} poster={{ shown: EVENTS.length, ship: "done" }} script={eventsScript} className="fs">
      {(s, _rect, layout) => (
        <div className={"fs-float fs-float--" + layout}>
          <div className="fs-float-thread">
            {HISTORY.map((item, i) => (
              <div key={i} className={"fs-group" + (item.kind === "user" ? " fs-group--user" : "")}>
                <ThreadItem item={item} />
              </div>
            ))}
            {EVENTS.map((item, i) => (
              <Collapse key={i} open={i < s.shown} reveal="drop" from="below">
                <div className="fs-group">
                  <ThreadItem item={item} />
                </div>
              </Collapse>
            ))}
            <Collapse open={s.ship !== "none"} reveal="drop" from="below">
              <div className="fs-group">
                <ShipCard step={s.ship} />
              </div>
            </Collapse>
          </div>
        </div>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 3. Team chat: who is here, and what they said to the agent                                                                    */

const PEOPLE = {
  maya: { name: "Maya", initials: "M", color: "#f4c7a1", ink: "#7a3d10" },
  sam: { name: "Sam", initials: "S", color: "#b9d6f7", ink: "#123f73" },
  lee: { name: "Lee", initials: "L", color: "#d9cdf3", ink: "#45307a" },
};
type Person = keyof typeof PEOPLE;

function Avatar({ who, size = 16, away }: { who: Person; size?: number; away?: boolean }) {
  const p = PEOPLE[who];
  return (
    <span className="fs-avatar" data-away={away || undefined} style={{ width: size, height: size, background: p.color, color: p.ink, fontSize: size * 0.42 }} aria-label={p.name}>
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
  { kind: "text", text: "Sam, it’s up. Accounts move to v2 one at a time behind the webhooks-v2 flag." },
];

type TeamState = { shown: number; samHere: boolean };

async function teamScript(a: Act<TeamState>) {
  await a.wait(400);
  await a.set({ shown: 1 });
  await a.wait(1300);
  await a.set({ shown: 2 });
  await a.wait(1200);
  await a.set({ samHere: true });
  await a.wait(1000);
  await a.set({ shown: 3 });
  await a.wait(1400);
  await a.set({ shown: 4 });
  await a.wait(700);
  await a.set({ shown: 5 });
}

/** The chat bar's people (apps/web ChatPeople): overlapping faces, dimmed while someone isn't looking at the chat, then Add people. */
function People({ samHere }: { samHere: boolean }) {
  return (
    <span className="fs-people" aria-label="People in this chat">
      <span className="fs-facepile">
        <Avatar who="maya" size={24} />
        <Avatar who="sam" size={24} away={!samHere} />
        <Avatar who="lee" size={24} away />
      </span>
      <span className="fs-icon-button">
        <UserPlusIcon />
      </span>
    </span>
  );
}

export function TeamShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill play="once" initial={{ shown: 0, samHere: false }} poster={{ shown: TEAM.length, samHere: true }} script={teamScript} className="fs">
      {(s, _rect, layout) => (
        <div className={"fs-team fs-team--" + layout}>
          <div className="fs-team-head">
            <span className="fs-team-title">Move billing webhooks to v2</span>
            <People samHere={s.samHere} />
          </div>
          <div className="fs-team-thread">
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
                  <p className="fs-text fs-team-text">{item.text}</p>
                ) : (
                  <div className="fs-team-text">
                    <Notice icon={GitPullRequestIcon}>{item.text}</Notice>
                  </div>
                )}
              </Collapse>
            ))}
          </div>
          <div className="fs-team-dock">
            <Composer hint="Message the chat" model={{ name: "Opus 5.5", logo: LOGOS.claude.light }} />
          </div>
        </div>
      )}
    </Stage>
  );
}

/** A running chat's message box: the text, then a row with + on the left and the model menu and Send on the right. */
function Composer({ hint, model }: { hint: string; model: { name: string; logo: string } }) {
  return (
    <div className="fs-composer">
      <div className="fs-composer-text fs-muted">{hint}</div>
      <div className="fs-composer-row">
        <span className="fs-icon-button">
          <PlusIcon />
        </span>
        <span className="fs-trigger fs-trigger--end">
          <span className="fs-trigger-label">
            <Mark src={model.logo} className="fs-mark--muted" />
            {model.name}
          </span>
          <ChevronDownIcon className="fs-trigger-caret" />
        </span>
        <span className="fs-send fs-send--idle">
          <ArrowUpIcon />
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 4. Every agent: the agents' marks in rings around the Dorks mark, turning for as long as the row is on screen                   */

type Ring = { r: number; seconds: number; marks: { src: string; gpt?: boolean }[] };
const L = LOGOS;
const RINGS: Ring[] = [
  { r: 150, seconds: 70, marks: [{ src: L.claude.light }, { src: L.openai.light, gpt: true }, { src: L.antigravity.light }] },
  { r: 270, seconds: 110, marks: [{ src: L.devin.light }, { src: L.codex.light }, { src: L.claude.light }, { src: L.opencode.light }, { src: L.antigravity.light }] },
  {
    r: 390,
    seconds: 150,
    marks: [
      { src: L.openai.light, gpt: true },
      { src: L.claude.light },
      { src: L.devin.light },
      { src: L.antigravity.light },
      { src: L.codex.light },
      { src: L.opencode.light },
      { src: L.claude.light },
    ],
  },
  {
    r: 510,
    seconds: 190,
    marks: [
      { src: L.antigravity.light },
      { src: L.devin.light },
      { src: L.openai.light, gpt: true },
      { src: L.claude.light },
      { src: L.codex.light },
      { src: L.opencode.light },
      { src: L.devin.light },
      { src: L.claude.light },
    ],
  },
];

export function ModelShot() {
  return (
    <Stage {...WIDE} compact={COMPACT} fill className="fs">
      {(_s, _rect, layout) => (
        <div className={"fs-orbit fs-orbit--" + layout} aria-hidden>
          {RINGS.map((ring, i) => (
            <div key={i} className="fs-ring" style={{ width: ring.r * 2, height: ring.r * 2, animationDuration: ring.seconds + "s", animationDirection: i % 2 ? "reverse" : "normal" }}>
              {ring.marks.map((m, k) => {
                const angle = (360 / ring.marks.length) * k + i * 23;
                return (
                  <span key={k} className="fs-ring-slot" style={{ transform: "rotate(" + angle + "deg) translateY(-" + ring.r + "px) rotate(" + -angle + "deg)" }}>
                    <span className="fs-tile" style={{ animationDuration: ring.seconds + "s", animationDirection: i % 2 ? "normal" : "reverse" }}>
                      <Mark src={m.src} className={m.gpt ? "fs-mark--gpt" : undefined} />
                    </span>
                  </span>
                );
              })}
            </div>
          ))}
          <span className="fs-orbit-center">
            <svg viewBox="0 0 200 200" aria-hidden>
              <path d={DORKS_MARK_PATH} />
            </svg>
          </span>
        </div>
      )}
    </Stage>
  );
}

/* ---------------------------------------------------------------------------------------------------------------------------- */
/* 5. Your own plans and your own cloud: the provider sign-ins and the sandbox provider, out of their settings pages              */

function SettingsRow({ icon, label, description, action, target }: { icon?: ReactNode; label: string; description: ReactNode; action: ReactNode; target?: string }) {
  return (
    <div className="fs-settings-row">
      {icon && <span className="fs-settings-icon">{icon}</span>}
      <span className="fs-settings-text">
        <span>{label}</span>
        <span className="fs-settings-description">{description}</span>
      </span>
      <span className="fs-button" data-target={target} data-cursor={target ? "pointer" : undefined}>
        {action}
      </span>
    </div>
  );
}

type BoatState = { boat: "off" | "waiting" | "on" };

async function plansScript(a: Act<BoatState>) {
  await a.wait(700);
  await a.move("boat-connect", { duration: 900 });
  await a.wait(200);
  await a.click();
  await a.set({ boat: "waiting" });
  await a.wait(1800);
  await a.set({ boat: "on" });
}

const BOAT_COPY = {
  off: { description: "Not connected", action: "Connect" },
  waiting: { description: "Finish signing in in your browser", action: "Open sign-in again" },
  on: { description: "Connected", action: "Disconnect" },
};

export function ConnectionsShot() {
  return (
    <Stage
      {...WIDE}
      compact={COMPACT}
      fill
      play="once"
      initial={{ boat: "off" }}
      poster={{ boat: "on" }}
      script={plansScript}
      cursor={{ at: { wide: { x: 700, y: 470 }, compact: { x: 300, y: 400 } }, idle: 1400 }}
      className="fs"
    >
      {(s, _rect, layout) => (
        <>
          <div className={"fs-plans fs-plans--" + layout}>
            <section className="fs-plans-section" aria-label="Provider connections">
              <div className="fs-plans-label">Provider connections</div>
              <div className="fs-settings-group">
                <SettingsRow icon={<Mark src={LOGOS.claude.light} />} label="Claude Code" description="Signed in" action="Manage" />
                <SettingsRow icon={<Mark src={LOGOS.codex.light} />} label="Codex" description="Signed in as sam@acme.dev" action="Manage" />
              </div>
            </section>
            <section className="fs-plans-section" aria-label="Sandbox provider">
              <div className="fs-plans-label">Sandbox provider</div>
              <div className="fs-settings-group">
                <SettingsRow
                  label="Boat"
                  description={
                    <span key={s.boat} className={s.boat === "on" ? "fs-ok fs-fade-in" : "fs-fade-in"}>
                      {BOAT_COPY[s.boat].description}
                    </span>
                  }
                  action={<span key={s.boat}>{BOAT_COPY[s.boat].action}</span>}
                  target="boat-connect"
                />
              </div>
            </section>
            <section className="fs-plans-section fs-plans-section--filler" aria-hidden>
              <div className="fs-plans-label">Base snapshot</div>
              <div className="fs-settings-group">
                <div className="fs-settings-row">
                  <Lines widths={[46, 30]} />
                </div>
                <div className="fs-settings-row">
                  <Lines widths={[38, 24]} />
                </div>
                <div className="fs-settings-row">
                  <Lines widths={[42, 28]} />
                </div>
              </div>
            </section>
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
