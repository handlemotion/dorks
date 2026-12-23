import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BlocksIcon,
  BoxIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleQuestionMarkIcon,
  CircleXIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  FilePenIcon,
  FolderTreeIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  InfoIcon,
  LayersIcon,
  ListFilterIcon,
  LoaderCircleIcon,
  MenuIcon,
  MessageSquareIcon,
  MonitorIcon,
  IconSidebarHiddenLeftWide,
  IconSidebarHiddenRightWide,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  SmartphoneIcon,
  SquareIcon,
  TabletIcon,
  TerminalIcon,
  ActivityIcon,
  GitCompareIcon,
  UserPlusIcon,
  UsersIcon,
  type AppIcon,
} from "@dorks/ui/icons";
import { LOGOS } from "@dorks/ui/logo";
import { DorksMark } from "#/components/DorksMark";
import { Collapse } from "#/components/stageshow/kit/motion/Collapse";
import { VerificationScene, type SceneStep } from "#/components/features/VerificationScene";
import { Stage } from "#/components/stageshow/kit/stage";
import "./walkthrough.css";
import { CHAPTERS, chapterAt, at, on, viewing, type Scene } from "./scene";

// A 1:1 replica of the Dorks desktop app at 1440 × 900 (apps/web: AppSidebar, SessionChat, ChatBlock, ShipCard, AgentStatus,
// ChatComposer, ChatDetails with ProgressPanel, PreviewBrowser and PullRequestPanel), drawn from the scene alone: one chat about
// invoice search, from the ask to production. Sizes and colours are the app's light theme: 13px UI, 14px conversation, 30px rows,
// 28px tabs, 6px controls, hairlines instead of shadows (the dropdown menu keeps its one).

type Tone = "working" | "awake" | "asleep";

function Dork({ tone, size = 14 }: { tone: Tone; size?: number }) {
  return (
    <span className={"wt-dork wt-dork--" + tone} style={{ width: size, height: size }}>
      <DorksMark size={size} flapsOnHover={tone === "working"} />
    </span>
  );
}

/** Types its text out once it is shown, a character every 28ms, then holds it. */
function Typed({ text, play }: { text: string; play: boolean }) {
  const [n, setN] = useState(play ? 0 : text.length);
  useEffect(() => {
    if (!play) return setN(text.length);
    setN(0);
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      setN(i);
      if (i >= text.length) clearInterval(t);
    }, 28);
    return () => clearInterval(t);
  }, [play, text]);
  return (
    <>
      {text.slice(0, n)}
      {play && n < text.length ? <span className="wt-caret" /> : null}
    </>
  );
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Sidebar                                                                                                                          */

function SideRow({ icon, children, end, selected, muted, id }: { icon: ReactNode; children: ReactNode; end?: ReactNode; selected?: boolean; muted?: boolean; id?: string }) {
  return (
    <div className={"wt-row" + (selected ? " wt-row--selected" : "") + (muted ? " wt-row--muted" : "")} data-wt={id}>
      <span className="wt-row-icon">{icon}</span>
      <span className="wt-row-label">{children}</span>
      {end ? <span className="wt-row-end">{end}</span> : null}
    </div>
  );
}

function PrNumber({ n, state }: { n: number; state: "open" | "merged" }) {
  return <span className={"wt-prnum wt-prnum--" + state}>#{n}</span>;
}

function Sidebar({ s }: { s: Scene }) {
  const shipped = at(s, "ship", 3);
  const nerdWorking = viewing(s, "ship") && !shipped;
  const apiWorking = at(s, "dorks", 0) && !at(s, "dorks", 2);
  return (
    <aside className="wt-sidebar">
      <div className="wt-titlebar">
        <span className="wt-lights">
          <i />
          <i />
          <i />
        </span>
        <IconSidebarHiddenLeftWide className="wt-bar-icon" />
        <span className="wt-grow" />
        <ArrowLeftIcon className="wt-bar-icon" />
        <ArrowRightIcon className="wt-bar-icon wt-bar-icon--off" />
      </div>
      <div className="wt-side-top">
        <SideRow icon={<img className="wt-org" src="/walkthrough/acme.jpg" alt="" width={16} height={16} draggable={false} />}>
          Acme <ChevronDownIcon className="wt-caret-icon" />
        </SideRow>
        <SideRow icon={<PlusIcon />}>New worker</SideRow>
        <SideRow icon={<ClockIcon />}>Automations</SideRow>
        <SideRow icon={<BoxIcon />}>Builds</SideRow>
        <SideRow icon={<BlocksIcon />}>Plugins</SideRow>
      </div>
      <div className="wt-strip" aria-label="Dorks">
        <span className={"wt-nerd wt-nerd--api" + (apiWorking ? " wt-nerd--working" : "")} title="api">
          <DorksMark size={14} />
          <i className={"wt-nerd-dot wt-nerd-dot--" + (apiWorking ? "working" : "asleep")} />
        </span>
        <span className="wt-nerd wt-nerd--web" data-selected={viewing(s, "ship") || undefined} title="Invoice Search Dork">
          {viewing(s, "ship") ? <Dork tone={nerdWorking ? "working" : "awake"} /> : <DorksMark size={14} />}
          {!viewing(s, "ship") ? <i className={"wt-nerd-dot wt-nerd-dot--" + (shipped || !at(s, "ask", 1) ? "awake" : "working")} /> : null}
        </span>
        <span className="wt-nerd wt-nerd--add">
          <PlusIcon />
        </span>
      </div>
      <div className="wt-group">
        <div className="wt-group-head">
          acme/web <ChevronDownIcon className="wt-caret-icon" />
        </div>
        <Collapse open={at(s, "automations", 1)} reveal="clip" className="wt-auto">
          <SideRow icon={<Dork tone="asleep" />} end={<ClockIcon className="wt-row-clock" />}>
            Update dependencies
          </SideRow>
        </Collapse>
        <Collapse open={at(s, "automations", 0)} reveal="clip" className="wt-auto">
          <SideRow icon={<Dork tone={on(s, "automations") ? "working" : "awake"} />} end={<ClockIcon className="wt-row-clock" />}>
            Triage new Sentry errors
          </SideRow>
        </Collapse>
        <SideRow
          selected={!viewing(s, "ship")}
          id="selected-row"
          icon={<Dork tone={!at(s, "ask", 1) ? "asleep" : shipped ? "awake" : "working"} />}
          end={at(s, "pr", 0) ? <PrNumber n={418} state={at(s, "ship", 1) ? "merged" : "open"} /> : undefined}
        >
          {at(s, "ask", 1) ? "Speed up invoice search" : "New worker"}
        </SideRow>
        <SideRow icon={<Dork tone="asleep" />} end={<PrNumber n={412} state="merged" />}>
          Add CSV export to invoices
        </SideRow>
        <SideRow icon={<Dork tone="asleep" />} end={<PrNumber n={409} state="merged" />}>
          Fix flaky checkout test
        </SideRow>
      </div>
      <div className="wt-group">
        <div className="wt-group-head">
          acme/api <ChevronDownIcon className="wt-caret-icon" />
        </div>
        <SideRow id="api-row" icon={<Dork tone={apiWorking ? "working" : "asleep"} />} end={<PrNumber n={77} state="merged" />}>
          Page invoices by cursor
        </SideRow>
        <SideRow icon={<Dork tone="asleep" />}>Rotate webhook secrets</SideRow>
      </div>
      <span className="wt-grow" />
      <div className="wt-side-foot">
        <SideRow icon={<SettingsIcon />} end={<CircleQuestionMarkIcon className="wt-bar-icon" />}>
          Settings
        </SideRow>
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Chat                                                                                                                             */

// Photos from Unsplash (unsplash.com/license), cropped to the face and saved in public/walkthrough.
const PEOPLE = {
  maya: { name: "Maya", photo: "/walkthrough/maya.jpg" },
  sam: { name: "Sam", photo: "/walkthrough/sam.jpg" },
  you: { name: "You", photo: "/walkthrough/you.jpg" },
};

function Face({ who, size = 16, away }: { who: keyof typeof PEOPLE; size?: number; away?: boolean }) {
  const p = PEOPLE[who];
  return <img className="wt-face" data-away={away || undefined} src={p.photo} alt={p.name} width={size} height={size} draggable={false} />;
}

/** A run of tool calls as one dim line ("Ran 2 commands, read a file"), shimmering while one of them runs. */
function ToolLine({ children, running }: { children: ReactNode; running?: boolean }) {
  return (
    <div className={"wt-toolline" + (running ? " wt-toolline--running" : "")}>
      {children}
      <ChevronRightIcon />
    </div>
  );
}

function Item({ open, children, id }: { open: boolean; children: ReactNode; id?: string }) {
  return (
    <Collapse open={open} reveal="drop" from="below">
      <div className="wt-item" data-wt={id}>
        {children}
      </div>
    </Collapse>
  );
}

const VERIFY_STEPS = ["Prod data", "Checkout", "Setup", "Base", "Your change", "Traces", "Compare"] as const;

function verifySteps(s: Scene): SceneStep[] {
  // How many steps have passed at each beat of the servers chapter.
  const passed = at(s, "servers", 5) ? 7 : at(s, "servers", 4) ? 5 : at(s, "servers", 3) ? 3 : 1;
  return VERIFY_STEPS.map((_, i) => (i < passed ? "passed" : i === passed ? "running" : "pending"));
}

const STEP_ICON: Record<SceneStep, { icon: AppIcon; cls: string }> = {
  pending: { icon: CircleDashedIcon, cls: "wt-step-icon wt-muted" },
  running: { icon: LoaderCircleIcon, cls: "wt-step-icon wt-muted wt-spin" },
  passed: { icon: CircleCheckIcon, cls: "wt-step-icon wt-tone-green" },
  skipped: { icon: CircleDashedIcon, cls: "wt-step-icon wt-muted" },
};

function VerificationCard({ s }: { s: Scene }) {
  const steps = verifySteps(s);
  const verified = at(s, "servers", 5);
  const running = steps.findIndex((x) => x === "running");
  return (
    <section className="wt-card wt-verify">
      <div className="wt-card-head">
        <span className={verified ? "wt-tone-greentext" : undefined}>{verified ? "Verified, no regressions" : "Verifying"}</span>
        <span className="wt-muted wt-tabular">
          <span className="wt-mono">4e1a2c9 → b7f03d1</span> · {verified ? "3m 08s" : at(s, "servers", 4) ? "2m 31s" : at(s, "servers", 3) ? "1m 22s" : "12s"}
        </span>
      </div>
      <div className="wt-verify-body">
        <VerificationScene steps={steps} verified={verified} className="wt-verify-scene" />
        <ol className="wt-verify-steps">
          {VERIFY_STEPS.map((label, i) => {
            const look = STEP_ICON[steps[i]!];
            return (
              <li key={label}>
                <look.icon className={look.cls} />
                <span className={i === running ? undefined : steps[i] === "pending" ? "wt-muted" : undefined}>{label}</span>
                {label === "Base" || label === "Your change" ? <span className="wt-muted wt-tabular wt-push">600 requests</span> : null}
                {label === "Compare" && verified ? <span className="wt-muted wt-tabular wt-push">p95 1.9s → 84ms</span> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

type Stage = { name: string; state: SceneStep; time?: string };

function ShipCard({ s }: { s: Scene }) {
  const b = at(s, "dorks") ? 3 : s.beat;
  const st = (passedAt: number, runAt: number): SceneStep => (b >= passedAt ? "passed" : b >= runAt ? "running" : "pending");
  const stages: Stage[] = [
    { name: "Checks", state: st(1, 0), time: b >= 1 ? "2m 41s" : undefined },
    { name: "Run database migrations", state: st(1, 0), time: b >= 1 ? "6s" : undefined },
    { name: "Deploy to production", state: st(2, 1), time: b >= 2 ? "48s" : undefined },
    { name: "Verify on production", state: st(3, 2), time: b >= 3 ? "1m 12s" : undefined },
  ];
  const done = b >= 3;
  return (
    <div>
      <section className="wt-card wt-ship">
        <div className="wt-card-head">
          <span>{done ? "Shipped #418" : "Shipping #418"}</span>
          <span className="wt-ship-meta wt-muted wt-tabular">
            <span className="wt-mono">9f3c2a2</span>
            {b >= 2 ? (
              <span className="wt-host">
                app.acme.com <ExternalLinkIcon />
              </span>
            ) : null}
            <span>· {done ? "4m 47s" : b >= 2 ? "3m 35s" : b >= 1 ? "2m 47s" : "4s"}</span>
          </span>
        </div>
        <ul className="wt-ship-stages">
          {stages.map((x) => (
            <li key={x.name}>
              {x.state === "passed" ? (
                <span className="wt-check">
                  <CheckIcon />
                </span>
              ) : x.state === "running" ? (
                <LoaderCircleIcon className="wt-step-icon wt-muted wt-spin" />
              ) : (
                <CircleDashedIcon className="wt-step-icon wt-muted" />
              )}
              <span className={x.state === "pending" ? "wt-muted" : undefined}>{x.name}</span>
              {x.time ? <span className="wt-push wt-muted wt-tabular">{x.time}</span> : null}
            </li>
          ))}
        </ul>
        <Collapse open={done} reveal="clip">
          <p className="wt-ship-note">Searched 48k invoices on app.acme.com: p95 is 91 ms and no new errors in Sentry.</p>
        </Collapse>
      </section>
    </div>
  );
}

function statusOf(s: Scene): { tone: Tone; text: string; time?: string } | null {
  if (!at(s, "ask", 1)) return null;
  if (at(s, "dorks", 1) && !at(s, "dorks", 2)) return { tone: "working", text: "Reading the message from api", time: "2s" };
  if (at(s, "ship", 3)) return { tone: "awake", text: "Dork is waiting for your next message" };
  if (at(s, "ship", 2)) return { tone: "working", text: "Opening app.acme.com/invoices", time: "2s" };
  if (at(s, "ship", 1)) return { tone: "working", text: "Watching the deploy of #418", time: "2m 47s" };
  if (at(s, "pr", 3)) return { tone: "working", text: "Waiting for a merge on #418", time: "8s" };
  if (at(s, "pr", 1) && !at(s, "pr", 2)) return { tone: "working", text: "Reading the CI log", time: "3s" };
  if (at(s, "pr", 0)) return { tone: "working", text: "Waiting for checks on #418", time: "1m 04s" };
  if (at(s, "servers", 2)) return { tone: "working", text: "Replaying 600 requests on base and change", time: "1m 22s" };
  if (at(s, "servers", 0)) return { tone: "working", text: "Starting web on :3000 and api on :4747", time: "6s" };
  if (at(s, "harness", 2)) return { tone: "working", text: at(s, "harness", 3) ? "Writing a benchmark for 50k invoices" : "Running pnpm test", time: "14s" };
  return { tone: "working", text: "Reading src/invoices/search.ts", time: "3s" };
}

function AgentStatus({ s }: { s: Scene }) {
  const st = statusOf(s);
  if (!st) return null;
  return (
    <div className={"wt-status" + (st.tone === "working" ? " wt-status--working" : "")} data-wt="status">
      <Dork tone={st.tone} size={15} />
      <span className="wt-status-text">{st.text}</span>
      {st.time ? (
        <span className="wt-status-time wt-tabular">
          {st.time}
          <ChevronRightIcon />
        </span>
      ) : null}
    </div>
  );
}

/** Keeps a thread's newest line in view: the transcript scrolls up as items land under it, like the app's stick-to-bottom. */
function useStickToEnd() {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const b = box.current;
    const c = content.current;
    if (!b || !c) return;
    const sync = () => {
      // Closed chapter items can overflow their zero-height rows while animating.
      const over = c.offsetHeight - b.clientHeight;
      c.style.transform = over > 0 ? "translateY(" + -over + "px)" : "";
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(c);
    ro.observe(b);
    return () => ro.disconnect();
  }, []);
  return { box, content };
}

const ASK = "Search on the invoices page times out for big accounts. Make it fast.";

/** The "Worked for" line a finished turn folds its work into (ChatBlock's WorkGroup): dim, at the messages' size, with a chevron. */
function Worked({ children }: { children: ReactNode }) {
  return (
    <div className="wt-toolline">
      Worked for {children}
      <ChevronRightIcon />
    </div>
  );
}

/** The hairline between a folded turn's work and its answer (ChatBlock's AnswerRule). */
const Rule = () => <div className="wt-rule" role="separator" />;

/**
 * A finished turn's cards, one at a time under its answers (ChatBlock's CardDeck): the latest, with dots for the others once
 * there are two.
 */
function Deck({ s }: { s: Scene }) {
  if (!at(s, "ship", 3)) return <VerificationCard s={s} />;
  return (
    <div>
      <div className="wt-deck-head">
        <span>Ship</span>
        <span className="wt-deck-dots">
          <ChevronLeftIcon />
          <i />
          <i data-on />
          <ChevronRightIcon className="wt-deck-off" />
        </span>
      </div>
      <ShipCard s={s} />
    </div>
  );
}

/**
 * The thread the way the app draws it: while a turn runs, the agent's words and one line per run of tools; when it ends, the work
 * folds into "Worked for …" over a hairline and the final answer, with one card under it. Teammates and other dorks write on the
 * left, outlined. PR events (opened, CI, a review, the merge) are part of the work, not lines of their own.
 */
function Thread({ s }: { s: Scene }) {
  const { box, content } = useStickToEnd();
  const foldA = at(s, "team", 1);
  const foldB = at(s, "pr", 0);
  const workedB = at(s, "ship", 3) ? "11m 40s" : at(s, "pr", 2) ? "7m 03s" : "6m 12s";
  return (
    <div className="wt-thread" ref={box}>
      <div className="wt-thread-content" ref={content}>
        <Item id="ask" open={at(s, "ask", 1)}>
          <div className="wt-bubble-row">
            <div className="wt-bubble">{ASK}</div>
          </div>
        </Item>
        <Item open={foldA}>
          <Worked>38s</Worked>
        </Item>
        <Item open={foldA}>
          <Rule />
        </Item>
        <Item id="first" open={at(s, "ask", 2)}>
          <p className="wt-text">I’ll look at how the invoices page searches first.</p>
        </Item>
        <Item open={at(s, "ask", 2) && !foldA}>
          <ToolLine running>Read 4 files, searched the code</ToolLine>
        </Item>
        <Item id="sam" open={at(s, "team", 1)}>
          <div className="wt-sender">
            <Face who="sam" size={20} />
            <b>Sam</b>
          </div>
          <div className="wt-bubble wt-bubble--peer">Can we turn the new search on for Northwind first?</div>
        </Item>
        <Item open={foldB}>
          <Worked>{workedB}</Worked>
        </Item>
        <Item open={foldB}>
          <Rule />
        </Item>
        <Item id="sam-reply" open={at(s, "team", 2) && !foldB}>
          <p className="wt-text">Sure. It’ll ship behind a search-v2 flag, on for Northwind first.</p>
        </Item>
        <Item id="tool1" open={at(s, "harness", 0) && !foldB}>
          <ToolLine>Read 6 files, ran 2 commands</ToolLine>
        </Item>
        <Item id="ilike" open={at(s, "harness", 1) && !foldB}>
          <p className="wt-text">
            Search scans every invoice with <code>ILIKE</code>. I’m adding a trigram index and a benchmark on 50k invoices.
          </p>
        </Item>
        <Item id="tool2" open={at(s, "harness", 2) && !foldB}>
          <ToolLine running={!at(s, "harness", 3)}>Edited 3 files, ran a command</ToolLine>
        </Item>
        <Item id="servers" open={at(s, "servers", 0) && !foldB}>
          <ToolLine running={!at(s, "servers", 5)}>Ran 2 commands, opened a preview</ToolLine>
        </Item>
        <Item id="verify" open={at(s, "servers", 2) && !foldB}>
          <VerificationCard s={s} />
        </Item>
        <Item id="answer" open={foldB}>
          <p className="wt-text">Search uses a trigram index now: p95 went from 1.9 s to 84 ms on 50k invoices. It ships behind search-v2, on for Northwind first, in #418.</p>
        </Item>
        <Item id="fix" open={at(s, "pr", 2)}>
          <p className="wt-text">CI caught a fixture that still used the old column name. Fixed and pushed; checks are green.</p>
        </Item>
        <Item id="shipped" open={at(s, "ship", 3)}>
          <p className="wt-text">Shipped. On app.acme.com search p95 is 91 ms, with no new errors in Sentry.</p>
        </Item>
        <Item id="deck" open={foldB}>
          <Deck s={s} />
        </Item>
        <Item id="ci" open={at(s, "pr", 1) && !at(s, "pr", 2)}>
          <ToolLine running>Read the CI log, edited a file</ToolLine>
        </Item>
        <Item id="ship" open={at(s, "ship", 1) && !at(s, "ship", 3)}>
          <ShipCard s={s} />
        </Item>
        <Item id="peer" open={at(s, "dorks", 1)}>
          <div className="wt-sender">
            <span className="wt-sender-dork">
              <DorksMark size={10} />
            </span>
            <b>api</b>
            <span className="wt-muted">· dork in acme/api</span>
          </div>
          <div className="wt-bubble wt-bubble--peer">Heads up: /invoices pages by cursor since #77. Offset paging goes away Friday.</div>
        </Item>
        <Item open={at(s, "dorks", 2)}>
          <Worked>52s</Worked>
        </Item>
        <Item open={at(s, "dorks", 2)}>
          <Rule />
        </Item>
        <Item id="reply" open={at(s, "dorks", 2)}>
          <p className="wt-text">Search pages by cursor now too. I told api it can drop offset paging.</p>
        </Item>
        <AgentStatus s={s} />
      </div>
    </div>
  );
}

function Menu({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={"wt-menu " + (className ?? "")} data-open={open || undefined} aria-hidden={!open}>
      {children}
    </div>
  );
}

function MenuItem({ icon, children, end, checked, sub }: { icon?: ReactNode; children: ReactNode; end?: ReactNode; checked?: boolean; sub?: string }) {
  return (
    <div className={"wt-menu-item" + (checked ? " wt-menu-item--on" : "")}>
      {icon ? <span className="wt-menu-icon">{icon}</span> : null}
      <span className="wt-menu-text">
        {children}
        {sub ? <span className="wt-menu-sub">{sub}</span> : null}
      </span>
      <span className="wt-push">{end ?? (checked ? <CheckIcon className="wt-menu-check" /> : null)}</span>
    </div>
  );
}

function Composer({ s, nerd = false }: { s: Scene; nerd?: boolean }) {
  const typing = on(s, "ask") && s.beat === 0;
  const working = at(s, "ask", 1) && !at(s, "ship", 3);
  return (
    <div className="wt-composer-wrap">
      <div className="wt-composer">
        <div className={"wt-composer-text" + (typing ? "" : " wt-muted")}>{typing ? <Typed text={ASK} play /> : nerd || on(s, "team") ? "Message the chat" : "Ask the agent to change your code…"}</div>
        <div className="wt-composer-row">
          <span className="wt-attach">
            <PlusIcon />
          </span>
          <span className="wt-chip">
            <BoxIcon />
            {nerd ? "Base machine" : "acme-web"}
            <ChevronDownIcon className="wt-caret-icon" />
          </span>
          <span className="wt-grow" />
          <span className="wt-chip wt-chip--model">
            <img src={LOGOS.claude.light} alt="" />
            Opus 5.5
          </span>
          <span className="wt-chip wt-chip--model">
            High
            <ChevronDownIcon className="wt-caret-icon" />
          </span>
          <span className="wt-usage" />
          <span className={"wt-send" + (typing ? " wt-send--ready" : working ? " wt-send--stop" : "")}>{working && !typing ? <SquareIcon /> : <ArrowUpIcon />}</span>
        </div>
      </div>
    </div>
  );
}

function Chat({ s }: { s: Scene }) {
  const team = at(s, "team", 0);
  // The chat's info menu says where it runs and which agents it uses; it opens while the visitor reads about machines.
  const info = on(s, "machine");
  return (
    <section className="wt-chat">
      <header className="wt-header">
        <MenuIcon className="wt-bar-icon" />
        <span className="wt-header-title">{at(s, "ask", 1) ? "Speed up invoice search" : "New worker"}</span>
        <span className="wt-grow" />
        {team ? (
          <span className="wt-people">
            <span className="wt-facepile">
              <Face who="you" size={22} />
              <Face who="maya" size={22} away />
              <span className="wt-face-pop">
                <Face who="sam" size={22} />
              </span>
            </span>
            <UserPlusIcon className="wt-bar-icon" />
          </span>
        ) : null}
        {at(s, "pr", 0) ? <span className="wt-header-pr">{at(s, "ship", 1) ? <GitMergeIcon className="wt-tone-violet" /> : <GitPullRequestIcon className="wt-tone-green" />}1</span> : null}
        <span className={"wt-bar-button" + (info ? " wt-bar-button--on" : "")}>
          <InfoIcon className="wt-bar-icon" />
        </span>
        <Menu open={info} className="wt-menu--info">
          <div className="wt-menu-label">This chat runs on</div>
          <MenuItem icon={<span className="wt-cloud">B</span>} sub="Acme’s own account">
            Boat
          </MenuItem>
          <MenuItem icon={<BoxIcon />} sub="web, api, postgres, redis">
            acme-web build
          </MenuItem>
          <Collapse open={at(s, "machine", 1)} reveal="clip">
            <div className="wt-menu-sep" />
            <div className="wt-menu-label">Agent</div>
            <MenuItem icon={<img src={LOGOS.claude.light} alt="" />} sub="Claude, on your Max plan">
              Opus 5.5
            </MenuItem>
            <MenuItem icon={<img src={LOGOS.openai.light} alt="" className="wt-gpt" />} sub="ChatGPT, on your Pro plan">
              GPT-5.5 for review
            </MenuItem>
          </Collapse>
        </Menu>
      </header>
      <Thread s={s} />
      <Composer s={s} />
    </section>
  );
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Chat details                                                                                                                     */

type TabId = "new" | "progress" | "artifacts" | "pr";

function Tab({ icon: Icon, children, on }: { icon: AppIcon | ComponentType<{ className?: string }>; children: ReactNode; on?: boolean }) {
  return (
    <span className={"wt-tab" + (on ? " wt-tab--on" : "")}>
      <Icon className="wt-tab-icon" />
      {children}
    </span>
  );
}

function PrTabIcon({ className }: { className?: string }) {
  return <GitPullRequestIcon className={className + " wt-tone-green"} />;
}
function MergedTabIcon({ className }: { className?: string }) {
  return <GitMergeIcon className={className + " wt-tone-violet"} />;
}

function NewTab() {
  const tools: [AppIcon, string][] = [
    [ActivityIcon, "Progress"],
    [LayersIcon, "Artifacts"],
    [GitCompareIcon, "Changes"],
    [FolderTreeIcon, "Files"],
    [MonitorIcon, "Computer"],
  ];
  return (
    <div className="wt-newtab">
      <div className="wt-search">
        <SearchIcon />
        Search PRs, artifacts and tools
      </div>
      <div className="wt-newtab-title">Tools</div>
      {tools.map(([Icon, label]) => (
        <div key={label} className="wt-newtab-row">
          <Icon />
          {label}
        </div>
      ))}
    </div>
  );
}

type Step = { icon: AppIcon; text: string; mono?: boolean; dot: "blue" | "green" | "red" | "grey"; ago: string; show: boolean };

function Progress({ s }: { s: Scene }) {
  const testsDone = at(s, "harness", 3);
  const steps: Step[] = [
    { icon: FileCodeIcon, text: "src/invoices/search.ts", mono: true, dot: "green", ago: "1m", show: true },
    { icon: FileCodeIcon, text: "src/invoices/InvoiceTable.tsx", mono: true, dot: "green", ago: "1m", show: true },
    { icon: TerminalIcon, text: 'rg -n "ILIKE" src db', mono: true, dot: "green", ago: "58s", show: true },
    { icon: TerminalIcon, text: 'psql -c "EXPLAIN ANALYZE …"', mono: true, dot: "green", ago: "51s", show: true },
    { icon: MessageSquareIcon, text: "Search scans every invoice with ILIKE.", dot: "grey", ago: "44s", show: at(s, "harness", 1) },
    { icon: FilePenIcon, text: "db/migrations/0042_invoice_trgm.sql", mono: true, dot: "green", ago: "38s", show: at(s, "harness", 2) },
    { icon: FilePenIcon, text: "src/invoices/search.ts", mono: true, dot: "green", ago: "31s", show: at(s, "harness", 2) },
    { icon: FilePenIcon, text: "src/invoices/search.bench.ts", mono: true, dot: "green", ago: "22s", show: at(s, "harness", 2) },
    { icon: TerminalIcon, text: "pnpm test", mono: true, dot: testsDone ? "green" : "blue", ago: testsDone ? "14s" : "now", show: at(s, "harness", 2) },
  ];
  return (
    <div className="wt-progress">
      <div className="wt-filter">
        <SearchIcon />
        <span className="wt-muted">Search or filter (type:shell, -status:failed)…</span>
        <span className="wt-grow" />
        <PlayIcon />
        <ListFilterIcon />
      </div>
      <div className="wt-progress-head">
        <MessageSquareIcon />
        {ASK}
      </div>
      <div className="wt-progress-steps">
        {steps.map((st, i) => (
          <Collapse key={i} open={st.show} reveal="clip">
            <div className={"wt-pstep" + (i === steps.length - 1 && st.show ? " wt-pstep--sel" : "")}>
              <st.icon />
              <span className={st.mono ? "wt-mono" : undefined}>{st.text}</span>
              <span className="wt-grow" />
              <i className={"wt-pdot wt-pdot--" + st.dot} />
              <span className="wt-muted wt-ago">{st.ago}</span>
            </div>
          </Collapse>
        ))}
      </div>
      <div className="wt-progress-detail">
        <div className="wt-pd-bar">
          <span>{testsDone ? "Ran pnpm test" : "Running pnpm test"}</span>
          <span className="wt-grow" />
          <span className="wt-muted wt-tabular">14:07:23</span>
        </div>
        <div className="wt-pd-section">
          <div className="wt-muted">Output</div>
          <pre className="wt-mono">
            {at(s, "harness", 2) ? " ✓ invoices/search.spec.ts (12 tests)\n" : ""}
            {testsDone ? " ✓ invoices/search.bench.ts  50k rows  84ms\n\n Test Files  14 passed (14)\n      Tests  212 passed (212)" : at(s, "harness", 2) ? " ⠋ invoices/search.bench.ts" : ""}
          </pre>
        </div>
      </div>
    </div>
  );
}

const INVOICES = [
  ["INV-20931", "Northwind Traders", "$12,400.00", "Paid"],
  ["INV-20877", "Northwind Traders", "$3,180.00", "Due"],
  ["INV-20702", "Northwind Health", "$940.00", "Paid"],
  ["INV-20511", "Northwind Traders", "$7,215.50", "Paid"],
  ["INV-20398", "Northwind Logistics", "$18,060.00", "Overdue"],
];

function Preview({ s }: { s: Scene }) {
  const searched = at(s, "servers", 1);
  return (
    <div className="wt-preview">
      <div className="wt-preview-bar">
        <ArrowLeftIcon className="wt-bar-icon" />
        <RotateCwIcon className="wt-bar-icon" />
        <span>
          web <span className="wt-muted">:3000</span>
        </span>
        <span className="wt-grow" />
        <span className="wt-device wt-device--on">
          <MonitorIcon />
        </span>
        <span className="wt-device">
          <TabletIcon />
        </span>
        <span className="wt-device">
          <SmartphoneIcon />
        </span>
        <ExternalLinkIcon className="wt-bar-icon" />
      </div>
      <div className="wt-preview-field">
        <div className="wt-page">
          <div className="wt-page-nav">
            <span className="wt-page-logo">acme</span>
            <span>Invoices</span>
            <span className="wt-muted">Customers</span>
            <span className="wt-muted">Reports</span>
          </div>
          <div className="wt-page-title">Invoices</div>
          <div className="wt-page-search">
            <SearchIcon />
            {searched ? <Typed text="northwind" play={on(s, "servers") && s.beat === 1} /> : <span className="wt-muted">Search invoices</span>}
            <span className="wt-grow" />
            {searched ? <span className="wt-muted wt-tabular">1,204 results · 84 ms</span> : null}
          </div>
          <div className="wt-page-table">
            {INVOICES.map((r, i) => (
              <div key={r[0]} className="wt-page-row" style={{ opacity: searched ? 1 : 0, transitionDelay: (searched ? 0.35 + i * 0.06 : 0) + "s" }}>
                <span className="wt-mono">{r[0]}</span>
                <span>{r[1]}</span>
                <span className="wt-tabular wt-push">{r[2]}</span>
                <span className={"wt-pill wt-pill--" + r[3]!.toLowerCase()}>{r[3]}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

type Check = { name: string; state: "running" | "passed" | "failed"; time: string };

function PullRequest({ s }: { s: Scene }) {
  const merged = at(s, "ship", 1);
  const failed = at(s, "pr", 1) && !at(s, "pr", 2);
  const green = at(s, "pr", 2);
  const checks: Check[] = [
    { name: "ci / typecheck", state: at(s, "pr", 1) ? "passed" : "running", time: "41s" },
    { name: "ci / test", state: green ? "passed" : failed ? "failed" : "running", time: green ? "2m 02s" : failed ? "1m 48s" : "" },
    { name: "ci / e2e", state: green ? "passed" : "running", time: green ? "2m 41s" : "" },
    { name: "Cloudflare Pages", state: at(s, "pr", 1) ? "passed" : "running", time: "1m 10s" },
  ];
  return (
    <div className="wt-pr">
      <div className="wt-pr-head">
        <div className="wt-pr-state">
          {merged ? (
            <span className="wt-tone-violet">
              <GitMergeIcon /> Merged
            </span>
          ) : (
            <span className="wt-tone-greentext">
              <GitPullRequestIcon /> Open
            </span>
          )}
          <span className="wt-muted">acme/web #418</span>
        </div>
        <div className="wt-pr-title">Speed up invoice search with a trigram index</div>
        <div className="wt-pr-meta">
          <span className="wt-code">main</span>
          <ArrowLeftIcon className="wt-bar-icon" />
          <span className="wt-code">dorks/invoice-search</span>
          <span className="wt-muted wt-tabular">
            4 files <span className="wt-tone-greentext">+96</span> <span className="wt-tone-redtext">−18</span>
          </span>
        </div>
      </div>
      <div className="wt-pr-tabs">
        <span className="wt-pr-tab">Overview</span>
        <span className="wt-pr-tab">
          Files <span className="wt-muted">4</span>
        </span>
        <span className="wt-pr-tab wt-pr-tab--on">
          Checks <span className="wt-muted">4</span>
        </span>
        <span className="wt-pr-tab">
          Comments <span className="wt-muted">1</span>
        </span>
        <span className="wt-grow" />
        {merged ? (
          <span className="wt-merged-pill">
            <GitMergeIcon /> Merged
          </span>
        ) : (
          <span className={"wt-merge" + (at(s, "pr", 3) ? "" : " wt-merge--off")}>
            <GitMergeIcon /> Squash and merge
          </span>
        )}
      </div>
      <ul className="wt-checks">
        {checks.map((c) => (
          <li key={c.name}>
            {c.state === "passed" ? (
              <CircleCheckIcon className="wt-step-icon wt-tone-green" />
            ) : c.state === "failed" ? (
              <CircleXIcon className="wt-step-icon wt-tone-red" />
            ) : (
              <LoaderCircleIcon className="wt-step-icon wt-muted wt-spin" />
            )}
            <span>{c.name}</span>
            <span className="wt-push wt-muted wt-tabular">{c.state === "running" ? "In progress" : c.time}</span>
          </li>
        ))}
      </ul>
      <Collapse open={at(s, "pr", 3)} reveal="clip">
        <div className="wt-review">
          <Face who="maya" size={20} />
          <div>
            <div>
              Maya <span className="wt-tone-greentext">approved</span> <span className="wt-muted">· just now</span>
            </div>
            <div className="wt-muted">Nice, the bench in CI is a good call.</div>
          </div>
        </div>
      </Collapse>
    </div>
  );
}

function Details({ s }: { s: Scene }) {
  // The newest tab, unless the visitor scrolled back to a chapter about an older one: then that one, as you would click back to it.
  const latest: TabId = at(s, "pr") ? "pr" : at(s, "servers") ? "artifacts" : at(s, "harness") ? "progress" : "new";
  const tab: TabId = viewing(s, "harness") && at(s, "harness") ? "progress" : viewing(s, "servers") && at(s, "servers") ? "artifacts" : viewing(s, "pr") && at(s, "pr") ? "pr" : latest;
  return (
    <section className="wt-details">
      <div className="wt-tabs">
        {tab === "new" ? (
          <Tab icon={SearchIcon} on>
            New tab
          </Tab>
        ) : null}
        {at(s, "harness", 0) ? (
          <Tab icon={ActivityIcon} on={tab === "progress"}>
            Progress
          </Tab>
        ) : null}
        {at(s, "servers", 0) ? (
          <Tab icon={LayersIcon} on={tab === "artifacts"}>
            Artifacts
          </Tab>
        ) : null}
        {at(s, "pr", 0) ? (
          <Tab icon={at(s, "ship", 1) ? MergedTabIcon : PrTabIcon} on={tab === "pr"}>
            #418
          </Tab>
        ) : null}
        <PlusIcon className="wt-bar-icon" />
        <span className="wt-grow" />
        <IconSidebarHiddenRightWide className="wt-bar-icon" />
      </div>
      <div className="wt-details-body">{tab === "new" ? <NewTab /> : tab === "progress" ? <Progress s={s} /> : tab === "artifacts" ? <Preview s={s} /> : <PullRequest s={s} />}</div>
    </section>
  );
}

const CREW_SESSIONS = [
  { title: "Build invoice search", working: "Running checks for #418", done: "Checks passed" },
  { title: "Deploy invoice search", working: "Watching the production deploy", done: "Deployed #418" },
  { title: "Verify invoice search", working: "Checking production latency", done: "91 ms p95 on production" },
] as const;

function NerdChat({ s }: { s: Scene }) {
  const done = at(s, "ship", 3);
  return (
    <section className="wt-chat wt-crew-chat">
      <header className="wt-header">
        <MenuIcon className="wt-bar-icon" />
        <span className="wt-header-title">Invoice Search Dork</span>
        <span className="wt-grow" />
        <InfoIcon className="wt-bar-icon" />
      </header>
      <div className="wt-thread">
        <div className="wt-thread-content">
          <div className="wt-item wt-bubble-row">
            <div className="wt-bubble">Ship faster invoice search and check it on production.</div>
          </div>
          <div className="wt-item">
            <p className="wt-text">I’ll start workers to build, deploy, and verify it.</p>
          </div>
          {CREW_SESSIONS.map((worker, i) => (
            <Item key={worker.title} open={at(s, "ship", i + 1)}>
              <div className="wt-toolline">
                <UsersIcon className="wt-step-icon" />
                <span>Report from {worker.title}</span>
                <ChevronRightIcon className="wt-caret-icon" />
              </div>
            </Item>
          ))}
          <Item open={done}>
            <p className="wt-text">Shipped #418. Invoice search is at 91 ms p95 on production.</p>
          </Item>
        </div>
      </div>
      <Composer s={s} nerd />
    </section>
  );
}

function CrewDetails({ s }: { s: Scene }) {
  return (
    <section className="wt-details">
      <div className="wt-tabs">
        <Tab icon={UsersIcon} on>
          Workers
        </Tab>
        <Tab icon={LayersIcon}>Artifacts</Tab>
        <PlusIcon className="wt-bar-icon" />
        <span className="wt-grow" />
        <IconSidebarHiddenRightWide className="wt-bar-icon" />
      </div>
      <div className="wt-details-body wt-crew-sessions">
        {[false, true].map((done) => {
          const workers = CREW_SESSIONS.filter((_, i) => at(s, "ship", i) && at(s, "ship", i + 1) === done);
          return (
            <Collapse key={String(done)} open={workers.length > 0} reveal="clip">
              <div className="wt-crew-group">
                <ChevronDownIcon className="wt-caret-icon" />
                {done ? "Done" : "In progress"}
                <span className="wt-muted">{workers.length}</span>
              </div>
              {workers.map((worker) => (
                <div key={worker.title} className="wt-crew-session">
                  <Dork tone={done ? "awake" : "working"} />
                  <div>
                    <div>{worker.title}</div>
                    <div className="wt-muted">{done ? worker.done : worker.working}</div>
                  </div>
                </div>
              ))}
            </Collapse>
          );
        })}
      </div>
    </section>
  );
}

/** Play the desktop chapter's beats in the classic card's illustration slot. */
export function ChapterPreview({ id }: { id: "team" | "servers" | "pr" | "ship" }) {
  const ch = chapterAt(id);
  const { beats } = CHAPTERS[ch]!;
  const initial = { ch, view: ch, beat: 0 };
  return (
    <Stage
      className="wt-card-stage"
      width={886}
      height={520}
      compact={{ below: 560, width: 358, height: 440 }}
      fill
      play="once"
      initial={initial}
      poster={{ ...initial, beat: beats.length }}
      script={async (act) => {
        for (const [index, delay] of beats.entries()) {
          await act.wait(delay);
          await act.set({ beat: index + 1 });
        }
      }}
    >
      {(s) => (
        <div className="wt-app wt-card-preview" data-chapter={id} data-beat={s.beat} aria-hidden="true" inert>
          {id === "team" ? <Chat s={s} /> : id === "ship" ? <NerdChat s={s} /> : <Details s={s} />}
        </div>
      )}
    </Stage>
  );
}

/** The whole app at 1440 × 900, drawn from the scene. */
export function AppReplica({ s }: { s: Scene }) {
  return (
    <div className="wt-app" aria-hidden>
      <Sidebar s={s} />
      <div className="wt-workspace" data-crew={viewing(s, "ship") || undefined}>
        <div className="wt-page-split">
          <Chat s={s} />
          <Details s={s} />
        </div>
        <div className="wt-page-split wt-crew">
          <NerdChat s={s} />
          <CrewDetails s={s} />
        </div>
      </div>
    </div>
  );
}
