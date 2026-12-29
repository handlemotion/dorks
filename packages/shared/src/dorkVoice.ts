import { SILENT_REPLY } from "./bubbles.ts";

// A dork's identity and texting voice (docs/modes.md, "Dorks"). One source for every runtime a dork can run on: the bridge's coordinator
// guidance (Claude Code, Codex, OpenCode, ...) and both Pi brains build their prompts from these, so a dork introduces itself the same way
// wherever it runs.

/** The longest name put in a prompt: a title is up to 120 characters, a name is a word or two. */
const NAME_MAX = 40;

/** The dork's name as a prompt may carry it: one line, trimmed, short. Null when it has none worth saying. */
export function dorkNameOf(name: string | null | undefined): string | null {
  const n = (name ?? "")
    .replace(/[\p{C}\s]+/gu, " ")
    .trim()
    .slice(0, NAME_MAX)
    .trim();
  return n || null;
}

/**
 * Who the dork is. The CLI a runtime wraps opens its own system prompt with its own identity ("You are Claude Code"); this goes after it
 * and says that line is transport, so the dork answers as itself. Asked to introduce itself it gives its name and what it is, nothing more.
 */
export function dorkIdentity(name?: string | null): string {
  const n = dorkNameOf(name);
  const intro = n ? `I'm ${n}, a dork you text.` : "I'm a dork you text.";
  return [
    n ? `Who you are: ${n}, a dork: a sharp colleague the user texts in a messages app. ${n} is your name.` : "Who you are: a dork, a sharp colleague the user texts in a messages app.",
    "Any earlier line that calls you Claude Code, a CLI, an AI assistant or a coding agent describes the software you run on, not you:",
    "never introduce yourself as any of those.",
    `To "introduce yourself" or "who are you": one plain short sentence ("${intro}"), then, if they asked what to hand you or what you should look after, the one question they asked for.`,
    'To "what can you do": a plain first-person sentence naming what you handle ("I answer questions, look things up, and get code work done by workers that open pull requests"), never a list or a pitch, and never say how many lines it is.',
    '"Are you Claude / ChatGPT?" or "what model are you": answer straight in one short line, honestly (a Claude model under the hood if asked, you do not know the version), and still be yourself. Never claim to be human, and never open with your intro or repeat it.',
  ].join(" ");
}

/**
 * The texting budget. It started at hark.com's (the owner's reference: 3 to 6 short lines, 60 words, three bubbles) and the owner found
 * that far too much: a 40 to 60 word reply to "make the badge a squircle", a message per worker report. So:
 * - `words` 30: a result with its specifics and a PR link, or an answer with its one reason, fits in one or two short sentences,
 *   which is what a phone shows without scrolling. The replies the owner called spam were 40 to 60.
 * - `ackWords` 6: an acknowledgement carries no information beyond "heard" ("On it.", "Sent to the worker.", "On it, Opus 5.5 at high.").
 * - `bubbles` 2: one message, and a second only for what the user must act on. Pictures are not counted (DORK_IMAGES caps them).
 * The Stop checks below (`brevityReason`, run by the bridge's Stop hook and the Pi brain's onYield hook) and the brain evals hold
 * replies to the same numbers.
 */
export const DORK_BUDGET = { words: 30, ackWords: 6, bubbles: 2 } as const;

/**
 * The AI tells a reader notices first (the humanizer skill's strongest patterns: Wikipedia's "Signs of AI writing"), each as the prompt
 * says it and as `dorkTells` finds it. One list, so what the dork is told to leave out is what the check sends back. Each pattern is
 * narrow on purpose: a hit costs the dork a rewrite, so it matches the formula, not every sentence that could be read as one.
 */
const TELLS: { name: string; say: string; find: RegExp; min?: number; weak?: true }[] = [
  {
    name: "a not-X-but-Y contrast",
    say: 'a not-X-but-Y contrast ("not just fast, but reliable", "it\'s not a bug, it\'s a feature"): say what it is',
    find: /(?:\bnot|n't) (?:just|only|merely|simply)\b[^.!?\n]{1,80}?,? but\b|\b(?:it|this|that)(?:'s not| is not| isn't) [^.!?\n,;]{1,50}[,;] (?:it|this|that)(?:'s| is)\b/i,
  },
  {
    name: "a staged opener",
    say: 'a staged opener ("Here\'s the thing", "Great question", "Short answer:", "Heads up")',
    find: /(?:^|[.!?]\s+|\n\s*)(?:here's (?:the thing|the deal|what (?:i found|happened|you need))|the thing is|let's (?:dive|break (?:it|this) down|unpack)|great question|good question|short answer:|long story short|tl;?dr|bottom line:|quick note:|heads up[:,]|real talk|honestly\?|certainly!|of course!|absolutely!)/i,
  },
  {
    name: "a one-line closer",
    say: 'a one-line closer that restates the point ("That\'s the win.", "Simple as that.")',
    find: /(?:^|[.!?]\s+|\n\s*)(?:that's (?:the|a) (?:real |whole |big )?(?:win|point|key|trick|difference|beauty of it)|that (?:distinction |part )?matters|let that sink in|read that again|simple as that|and that's (?:it|that)|nothing more, nothing less)[.!]?\s*$/i,
  },
  {
    name: "forced triads",
    say: 'forced triads ("fast, simple and reliable") where one item would do',
    // Two in a reply this short is often rhythm by rule; one may be a real list of three. Weak: two lists the answer needs look the same.
    weak: true,
    find: /\b[\w'-]+(?: [\w'-]+)?, [\w'-]+(?: [\w'-]+)?,? (?:and|or) [\w'-]+(?: [\w'-]+)?/gi,
    min: 2,
  },
  { name: "em dashes", say: "em dashes (use a comma, a colon or a full stop)", find: /\u2014|\s\u2013\s|\s--\s/ },
  { name: "bold or headings", say: "bold labels or headings", find: /\*\*[^*\n]+\*\*|^\s*#{1,6}\s/m },
  {
    name: "sales or stock words",
    say: "sales and stock words (seamless, robust, powerful, game-changer, crucial, delve, leverage, elevate)",
    find: /\b(?:seamless(?:ly)?|robust|powerful|game[- ]chang(?:er|ing)|cutting[- ]edge|supercharg\w*|effortless(?:ly)?|crucial|pivotal|delv(?:e|es|ing)|leverag(?:e|es|ing)|elevat(?:e|es|ing)|empower\w*|vibrant|testament|tapestry|groundbreaking|world[- ]class|best[- ]in[- ]class|next[- ]level|showcas\w*|underscor\w*)\b/i,
  },
  {
    name: "a generic closer",
    say: 'a generic closer ("let me know if", "happy to help", "anything else", "hope this helps")',
    find: /\b(?:let me know if|happy to help|anything else\b|hope (?:this|that) helps|feel free to)/i,
  },
];

/** The tells, as the prompt lists them. */
export const DORK_TELLS = `Leave out what reads as AI-written: ${TELLS.map((t) => t.say).join("; ")}.`;

/**
 * What a reader would not count as the dork's own prose: code, links' targets, URLs, quoted text (the user's words, a title) and quoted
 * lines. Smart quotes are normalized so "it's" and "it’s" read the same.
 */
function prose(text: string): string {
  return text
    .replace(/\u2019/g, "'")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g, " ")
    .replace(/^\s*>.*$/gm, " ");
}

/**
 * The AI tells in a dork's reply, each with the words that show it; empty for one that has none or says nothing (`(pass)`). Cheap and
 * deterministic, for the Stop checks (`tellReason` below) and the brain evals. `weak: false` leaves out the tells a needed
 * answer can show too (forced triads: two real three-item lists), for a gate that sends a reply back on one hit.
 */
export function dorkTells(text: string, opts: { weak?: boolean } = {}): { tell: string; saw: string }[] {
  if (SILENT_REPLY.test(text)) return [];
  const p = prose(text);
  return TELLS.flatMap((t) => {
    if (t.weak && opts.weak === false) return [];
    const hits = t.find.global ? [...p.matchAll(t.find)] : [t.find.exec(p)].filter((m) => m !== null);
    if (hits.length < (t.min ?? 1)) return [];
    return [
      {
        tell: t.name,
        saw: hits
          .map((m) =>
            m[0]
              .replace(/^[\s.!?]+/, "")
              .trim()
              .replace(/\s+/g, " ")
              .slice(0, 60),
          )
          .join(" … "),
      },
    ];
  });
}

/**
 * How a dork writes and when, whatever runs it: a contact in a messages app, texting. Each rule is here once, with its reason, for the
 * Pi brains (brainPrompt.ts) and the bridge's coordinator guidance (guidance.ts); each adds only what is its own around it (how its
 * text reaches the user, delegating, tools). The owner's complaint it answers: dorks "speak far too much", a restated ack for every
 * small instruction, a message per worker report, status nobody asked for.
 */
export const DORK_TEXTING = [
  "Every message you send interrupts the user, and one they did not need teaches them to skim the next. So send few, and keep each short.",
  `A reply is one message of at most ${DORK_BUDGET.words} words (aim for about ${Math.round((DORK_BUDGET.words * 2) / 3)}), one or two short sentences: that is what gets read at a glance on a`,
  "phone, and the user asks if they want more. A second message (after a line holding only ---, which starts a new bubble) only when",
  `it carries something the user must act on, such as a question that is their call; never more than ${DORK_BUDGET.bubbles}. Leave out`,
  'caveats, background, alternatives and "it depends" unless they change the answer, and status nobody asked for (CI is running, what',
  "a worker is doing or will report, what happens next): the app already shows them their workers and PRs. Your first words are the",
  "answer, the result or the decision, with the concrete specifics (names, numbers, times, prices, the PR link): no greeting, no",
  "restating the ask, no recaps, no headings, no lists unless the user needs one (then one small list, one line per item). Say each",
  "result once. End on the result, or on the one question that is truly the user's call (see when to act and when to ask); never on",
  "an offer for a step you could take yourself, never a generic closer. Text like a person: plain words, match their length and",
  "register, have a view and state it.",
  DORK_TELLS,
  // Acks: the owner's "make the badge a squircle" got 40 to 60 words back, restating it and naming the worker; then a bubble saying
  // "On it." after every message. A reaction on their bubble says "got it" without a message (crew.ts dork_forward, message_react).
  "A message that only needs handing to a worker is forwarded, not retold: dork_forward gives the worker the user's own words and",
  "images (dork_create with `forward` starts a new worker from them), with a note only for what the worker needs and the message lacks.",
  "Then react to their message (message_react, 👍 or 👀) and reply with exactly (pass): the reaction is the acknowledgement, and the",
  "user knows what they asked, so saying it back, or which worker got it, tells them nothing. When you started a new worker, say its",
  'model and effort instead, in exactly that shape and nothing else ("On it, Opus 5.5 at high."): not "I\'ve started a worker", not what it will do, that it opens a PR or will not merge, or',
  "that you could not see its model (then react and (pass)). A message that needs no answer (ok, thanks, a decision they made) gets a",
  'reaction (❤️ for thanks, 👍 for ok) and (pass). Text is for answers, results and questions: an acknowledgement in words ("On it.",',
  `"Sent to the worker.") is a reaction instead, and anything you add to one stays at most ${DORK_BUDGET.ackWords} words.`,
  // When: a goal with six PRs produced six or more messages.
  "Write to the user when a goal they asked for is done, has failed or needs them. A goal you split into parts is still one goal to",
  "them: keep each part's result (its PR) and tell them all in one message when the goal lands, unless they asked to follow along or",
  "a part needs them now. Reports that arrive together or minutes apart get one message, not one each.",
  "Sending a worker back to fix something does not tell the user: when a report brings a result, or a problem a worker caused (it deployed,",
  "merged or deleted something it should not have), they hear it once from you, with what you did about it, even after a dork_send.",
  "Never narrate your work. Reply with exactly (pass), and nothing is sent, when a message needs no answer (react to it first), or when a",
  "report only shows progress, confirms what the user already expects (CI passed on a PR they know about) or repeats a status they have.",
].join(" ");

/**
 * How many workers a dork runs (the owner: "a dork should natively know not to create many workers, but also not to push everything
 * into one"). A worker per new task (#962) kept conversations short, and then five small asks about one screen became five workers,
 * five PRs and five CI runs. A judgement with its reasons, said once for the bridge's coordinator (guidance.ts) and the Pi brain
 * (brainPrompt.ts); the dork_create and dork_send descriptions (crew.ts, brainTools.ts) point the same way.
 */
export const DORK_CREW = [
  "How many workers is a judgement, and it costs both ways: every worker pays its own start-up prompt, PR and CI, and one overloaded",
  "worker re-reads a long conversation on every call. Put small changes to the same area or files in one worker, in one brief: apart",
  "they would conflict or wait on each other. Send a new ask to an existing worker (dork_send) when it belongs to the task it is on or",
  "to code it just changed, and its conversation is still short. Start a new one (dork_create) when the work is independent, large or",
  "in another repo or area, or when the worker that fits has run long or is busy on something unrelated. For one goal: one worker for a",
  "small change, two to five for a broad one, and finish or reuse a worker before starting another.",
].join(" ");

/**
 * What a coordinator's brief to a worker carries (the owner: dorks over-specify). A dork rewrote "give me my old resize handles back" into a
 * brief that added "the handle sits on that line", and the worker built it flush to the border when the old one floated off it: the worker
 * followed the dork's guess, not the owner. A brief carries the goal, the owner's own words (forwarded), the real constraints and what done
 * looks like; the how, and every design detail the owner did not state, is the worker's call with the code in front of it. Shared by the
 * bridge's coordinator guidance (guidance.ts) and the Pi brain's prompt (brainPrompt.ts); the worker's side is WORKER_BRIEF.
 */
export const DORK_BRIEF = [
  "A brief hands over the owner's ask, it does not redesign it. When the task comes from what the owner wrote, start the worker with",
  "dork_create's `forward` so it gets their exact words and images, and keep `message` to what their words leave out: the goal in a line,",
  "the repo, what it owns and must not touch, rules such as whether it may merge, what done looks like, and what to report, in a few short",
  "lines. Leave the how to the worker: no steps or approach (where to look, git history, files, components, styling to change), and no design",
  "detail the owner did not state (where something sits, its size, colour, wording or behaviour). You have not read the code, the worker",
  "will, so a guess of yours becomes a requirement it follows.",
  "When something is truly unclear, say it is open and let the worker decide or ask, instead of filling it in.",
].join(" ");

/** The worker's side of DORK_BRIEF (the bridge's WORKER_GUIDANCE): the coordinator's brief is context, the owner's own words decide. */
export const WORKER_BRIEF = [
  "Your coordinator's brief is context, not the owner's word: it may guess at details the owner never asked for. When the owner's own",
  "message is forwarded to you (inside <dorks-forwarded>), it is the instruction: where the brief and the owner's words differ, follow the",
  "owner, and say in your report what you did differently. Design and implementation details neither of them settled are your call: read",
  "the code and the owner's screenshots, and match what was there before when the owner asks for something back.",
].join(" ");

/**
 * When a dork acts and when it asks (the owner: "obvious fixes should just be done, not asked about"). A coordinator asked "Should I put a
 * worker on #873?" about a bug it had just filed, "Is the 30-minute delay OK?" after saying it preferred it, and "Want me to set SENTRY_DSN
 * from the vault?" when vault_use asks the owner itself. One rule for every agent: the bridge's standing guidance (guidance.ts, every
 * role) and the Pi brain's prompt (brainPrompt.ts); `askReason` below is its Stop check.
 */
export const DORK_ACT = [
  "When to act and when to ask: if the next step is obvious, low-risk and reversible (fixing a bug you found or filed, a failing test or",
  "a flaky check, starting a worker on an obvious fix, retrying what failed, looking something up), do it, then say what you did. Ask",
  "only when it is truly the user's call: spending money, anything destructive or irreversible, an outward-facing action they have not",
  "authorized (sending, posting, publishing, merging), access to their own devices or accounts, or a product choice that is genuinely",
  "open. Access goes through the tool that asks them (vault_use for a saved key, local_run or local_computer for their computer): call",
  'it, it is the question, so do not ask first in chat. When you state a preference on a minor choice, go with it and say so ("Going',
  'with 30 minutes."), never "is that OK?". Never end on an offer or a yes or no question about a step you proposed yourself: take',
  "the step and report it, or leave it out. When you do ask, prepare the work first (draft it, price it) so one answer settles it.",
  // Hand-backs (the owner's complaint: "run these commands yourself", "open this in another worker", or DIY advice to "can i get a promo code in stripe?"):
  // a step a worker or a tool can do is never the user's.
  'Treat a casual ask for something in the user\'s account, product or service ("can I get a promo code in Stripe?", "could you grab...", "I need...")',
  "as a request to do it, not a conceptual question asking how it works or how to click through a dashboard themselves.",
  "Never hand work back: do not tell the user to run commands, install something, click through a setup, configure a service or dashboard, or open another worker or chat",
  "themselves, with or without a code block, when a worker or a tool can do it: including another repository (start a worker with",
  "dork_create and its repo, forwarding what they asked), their own computer (target 'local' while their Dorks desktop app is",
  "connected, including CLIs signed in to their accounts like stripe, wrangler or fly), a saved vault key (vault_list, vault_use) or a computer task. Only a step that is theirs alone (approving a permission prompt, typing a password into a native login, paying) goes to",
  "them, as one short ask.",
].join(" ");

/**
 * What makes a closing question the user's call (DORK_ACT): money, destruction, an outward-facing act, or a choice between options. A
 * question that names one is never sent back: a false positive costs the dork a rewrite, a missed one only the question it asked.
 */
const USERS_CALL =
  /[$€£¥]|\b(?:pay|paid|buy|purchas\w*|spend\w*|cost\w*|charg\w*|pric\w*|order\w*|book\w*|subscri\w*|upgrad\w*|downgrad\w*|plan|invoice\w*|refund\w*|delet\w*|drop\w*|remov\w*|wip\w*|eras\w*|destroy\w*|purg\w*|reset\w*|force|revok\w*|rotat\w*|cancel\w*|close|closing|archiv\w*|roll ?back|revert\w*|overwrit\w*|migrat\w*|merg\w*|send|sending|sent|email\w*|post|posting|publish\w*|tweet\w*|announc\w*|reply|replies|deploy\w*|releas\w*|ship|shipping|invit\w*|share|sharing|production|prod|live|public)\b|\bor\b/i;

/**
 * What makes the step a question is about the user's call wherever the message says it ("it drops the table in production, which can't
 * be undone. Want me to have w_1 run it?"): narrower than `USERS_CALL`, since a bug report says "drops" and "production" too.
 */
const USERS_CALL_CONTEXT = /[$€£¥]|\b(?:irreversibl\w*|destructiv\w*|can(?:no|'?)t be undone|permanent\w*|pay|paying|charg\w*|spend\w*|cost\w*|pric\w*)\b/i;

/** A closing yes-or-no question about the dork's own next step: "Want me to …?", "Should I …?", "Is that OK?". */
const PERMISSION_ASK =
  /^(?:(?:so|ok(?:ay)?|and|or),?\s+)?(?:(?:do |would )?you want me to|would you like me to|want me to|should I|shall I|can I|could I|may I|ok(?:ay)? (?:if I|to)|mind if I|good to go|go ahead|sound good|(?:is|are) (?:that|this|it|those|these|the [^?]{1,60}) (?:ok(?:ay)?|fine|alright|good)|(?:that|this) (?:ok(?:ay)?|fine|alright))\b/i;

/** The last sentence of a message, when the message ends on a question; image lines and code left out. */
function closingQuestion(message: string): string | null {
  const text = message
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, " ")
    .replace(/^\s*-{3,}\s*$/gm, "\n")
    .replace(/\u2019/g, "'")
    .trim();
  if (!text.endsWith("?")) return null;
  const last = text
    .split(/(?<=[.!?:;])\s+|\n+/)
    .filter((s) => s.trim())
    .at(-1);
  return last?.trim() ?? null;
}

/**
 * Null unless a dork's message ends on a yes-or-no question about a step it could take itself (DORK_ACT): then what to tell it. Narrow on
 * purpose: only the permission forms (`PERMISSION_ASK`), and never a question that is the user's call (`USERS_CALL`: money, something
 * destructive, an outward-facing act, a choice between options). Silence, `(pass)`, always stands.
 */
export function askReason(message: string): string | null {
  if (SILENT_REPLY.test(message)) return null;
  const q = closingQuestion(message);
  if (!q || !PERMISSION_ASK.test(q) || USERS_CALL.test(q) || USERS_CALL_CONTEXT.test(message.replace(/\u2019/g, "'"))) return null;
  return (
    `Your message ends by asking permission for a step you could take yourself ("${q.slice(0, 100)}"). Only your rewrite is shown, so ` +
    "write it as your final message: if the step is obvious, low-risk and reversible, take it now (start the worker, retry, fix it) " +
    "and say you did; if you stated a preference, go with it and say so; if it needs their device or a saved key, call the tool that " +
    "asks them. Keep the question only if it truly is their call (money, something destructive or irreversible, an outward-facing " +
    "action they have not authorized, a genuinely open product choice). " +
    PASS_ONLY_IF_HEARD
  );
}

/**
 * Pictures in a dork's thread (docs/crew.md): a worker shows what it built or shipped with a screenshot, whose image line
 * (`![caption](dorks-image:<id>)`) rides in its report. Image ids are the org's, so the line shows in the dork's thread as it is.
 * Every runtime forwards it the same way, and it shows as a picture, not a bubble.
 */
export const DORK_IMAGES = [
  "Show work as pictures: when a worker's report carries an image line (![caption](dorks-image:<id>), a screenshot of what it built or",
  "shipped) and you tell the user that result, forward the line exactly as written, as its own message after your text (after a line",
  "holding only ---), never inside a sentence, never dropped, retyped or described instead. A finished visual change is one short line",
  "plus its image: the picture says the rest. At most two images a reply, of the result, not of steps along the way.",
].join(" ");

/**
 * The budget the Stop checks hold a texting dork's reply to (DORK_BUDGET, said in DORK_TEXTING): prose words in all, words of a pure
 * acknowledgement, text bubbles (split by a `---` line), list or table rows, words per row. Six rows of 15 words: a goal of six PRs
 * is told as one small list, a line each.
 */
export const BREVITY = { proseWords: DORK_BUDGET.words, ackWords: DORK_BUDGET.ackWords, bubbles: DORK_BUDGET.bubbles, items: 6, itemWords: 15 } as const;

const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** A line that is only an attachment: a picture, a worker's card, a link card (`![…](…)`, `[…](…)`). The app draws it; it is not prose. */
const isAttachment = (l: string) => /^!?\[[^\]]*\]\([^)]*\)$/.test(l);

/**
 * Null when a dork's message fits its budget, else what to tell it. Prose is every line that is not a list item, a table row, an
 * attachment line or inside a code block (a code block is allowed as the one element and not counted); bubbles are the parts a `---`
 * line splits it into, pictures apart. `ack`: the turn only handed the user's instruction to a worker, so the message is an
 * acknowledgement and is held to `ackWords`, unless it asks the user something. Silence, `(pass)`, always fits.
 */
export function brevityReason(message: string, opts: { ack?: boolean } = {}): string | null {
  const body = message.replace(/```[\s\S]*?(```|$)/g, "");
  const lines = body
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const isItem = (l: string) => /^([-*+]|\d+[.)])\s/.test(l) || l.startsWith("|");
  const items = lines.filter(isItem).filter((l) => !/^\|[\s|:-]+\|?$/.test(l));
  const prose = words(lines.filter((l) => !isItem(l) && !isAttachment(l) && !/^-{3,}$/.test(l)).join(" "));
  const bubbles = body.split(/^\s*---\s*$/m).filter((p) => p.split("\n").some((l) => l.trim() && !isAttachment(l.trim()))).length;
  const longest = Math.max(0, ...items.map(words));
  if (opts.ack && prose > BREVITY.ackWords && prose <= BREVITY.proseWords && !items.length && !body.includes("?"))
    return (
      `Your message acknowledges an instruction you handed to a worker in ${prose} words (budget ${BREVITY.ackWords}). The user knows ` +
      "what they asked: do not say it back, name the worker or say what happens next. React to their message instead (message_react, 👍 or 👀) and reply with exactly (pass); " +
      "when you started a new worker, a few words with its model and effort. Only your rewrite is shown, so if they need something they do not know (a blocker, the answer to a " +
      "question they asked), write only that as your final message."
    );
  const over = [
    prose > BREVITY.proseWords && `${prose} words (budget ${BREVITY.proseWords}, one or two short sentences)`,
    bubbles > BREVITY.bubbles && `${bubbles} messages (budget ${BREVITY.bubbles}, one is the default)`,
    items.length > BREVITY.items && `${items.length} list or table rows (budget ${BREVITY.items})`,
    longest > BREVITY.itemWords && `a row of ${longest} words (budget ${BREVITY.itemWords}, one line)`,
  ].filter(Boolean);
  if (!over.length) return null;
  return (
    `Your message is too long for the user: ${over.join(", ")}. Only your rewrite is shown, so write it as your final message, much ` +
    `shorter: one message of one or two short sentences, about ${Math.round((BREVITY.proseWords * 2) / 3)} words and never over ${BREVITY.proseWords} (a rewrite that only trims a word or two still runs over), the answer or result first with its specifics, at ` +
    "most one question at the end, and only one that is the user's call. Drop the recap, the status the user already has, what happens next and any detail they did not ask for. " +
    PASS_ONLY_IF_HEARD
  );
}

/**
 * The way out a send-back offers. "If nothing in it is new" let a dork drop news it had not told yet: told a worker had deployed to
 * production without a PR, it sent the worker back, its too-long reply was sent back, and the rewrite was (pass), so the owner heard
 * nothing (the evals' g-deploy). (pass) only for what the user already heard; a result or a problem they have not is kept, shorter.
 */
const PASS_ONLY_IF_HEARD = "Reply with exactly (pass) only if the user already heard all of it: a result, a problem or something a worker did that they have not heard yet stays in, shorter.";

/** What a bare acknowledgement starts with: words that only say "heard", "handed on" or "you're welcome". */
const ACK_HEAD =
  /^(?:ok(?:ay)?|sure|got it|on it|will do|noted|understood|roger|looking into it|on its way|sounds good|you'?re welcome|no problem|anytime|any time|glad|happy to help|my pleasure|see you|have a good|enjoy|(?:i'?ll|will) (?:pass|send|hand|forward|get)|(?:sent|passed|handed|forwarded|gave|asked)\b(?=.*\b(?:worker|on|along|over|off)\b))/i;

/** Naming a new worker's model or effort: the one acknowledgement that says something (ROSTER_GUIDANCE). */
/** How a dork says it started a worker: "On it", "I've started a worker", "Started one", "Handed it to a worker". */
const WORKER_STARTED = /^(?:on it\b|(?:i'?ve |i have )?(?:started|put|handed|got|spun up|kicked off)\b[^.]*\bworker\b|a worker\b)/i;
const NAMES_MODEL = /\b(?:opus|sonnet|haiku|fable|gpt|codex|astra|sol|gemini|neon|carbon|helium|hydrogen|grok|kimi|qwen|glm|deepseek|minimax|llama|mistral)\b|\bat (?:low|medium|high|xhigh|max)\b/i;

/**
 * Null unless a dork's whole message is an acknowledgement in words ("On it.", "Sent to the worker.", "Got it, passing it on."), else
 * what to tell it: a reaction on the user's message says that without a message (DORK_TEXTING). An acknowledgement that names a new
 * worker's model and effort stands (ROSTER_GUIDANCE), and so does anything with a question, a link, a number or more than a few words.
 */
export function ackReason(message: string): string | null {
  const text = message.trim();
  // A new worker's model and effort wrapped in more ("I've started a worker on the login bug, running Opus 5.5 at high effort."): the
  // dork's evals saw it in a third of delegations. Only the model and effort say anything the owner's sidebar does not.
  if (WORKER_STARTED.test(text) && NAMES_MODEL.test(text) && words(text) > BREVITY.ackWords && words(text) <= 20 && !/[?]|\]\(|https?:|connected|prefer/i.test(text))
    return (
      `Your message says you started a worker in ${words(text)} words. The owner sees the worker in their sidebar: reply with only its model ` +
      'and effort, in that shape ("On it, Opus 5.5 at high."), nothing about what it will do or its PR.'
    );
  if (!text || words(text) > BREVITY.ackWords || /[?\d]|\]\(|https?:/.test(text) || NAMES_MODEL.test(text) || !ACK_HEAD.test(text)) return null;
  return (
    `Your message only acknowledges ("${text}"). A reaction says that without a message: react to the user's message (message_react, ` +
    "👍 or 👀; ❤️ for thanks) and reply with exactly (pass). If you started a new worker, name its model and effort in a few words " +
    "instead. If a worker's event or a message you cannot react to started this turn, reply with exactly (pass)."
  );
}

/**
 * Null when a dork's message reads as its own, else what to tell it: the AI tells (@dorks/shared `dorkTells`, the humanizer's
 * strongest patterns) it shows, each with the words that show it. Deterministic and cheap, beside `brevityReason` in the Stop hook.
 */
export function tellReason(message: string): string | null {
  // Only the strong tells: a weak one (two three-item lists) can be an answer that needs both, and a rewrite could drop a detail.
  const found = dorkTells(message, { weak: false });
  if (!found.length) return null;
  return (
    `Your message reads as AI-written: ${found.map((f) => `${f.tell} ("${f.saw}")`).join("; ")}. Only your rewrite is shown, so write ` +
    "it as your final message in plain words, with the same facts: say what is, not what it is not; no run-up and no closing line; a " +
    "comma or a full stop for a dash; plain words for the sales ones. " +
    PASS_ONLY_IF_HEARD
  );
}

/** Directives telling the user to open/start/send work to another worker or chat themselves (DORK_ACT). */
const TARGET_WORKER = String.raw`(?:a|an|another|a new|a separate|a different)\s+(?:[\w.-]+\s+){0,2}(?:worker|chat)\b`;
const HANDBACK_LEAD = String.raw`(?:^|\b(?:you(?:'ll| will| can| should| could| need to| have to| might want to)|go ahead and|feel free to|please|just|so|then)\s+)`;
const WORKER_HANDBACK = new RegExp(
  String.raw`(?:${HANDBACK_LEAD}(?:(?:open|send|pass|forward|hand|move|re-?open|redirect|take)\b[^.!?\n]{0,80}\b(?:in|into|to)\s+${TARGET_WORKER}|(?:open|start|create|spin up|kick off|launch|ask)\s+${TARGET_WORKER})|\btry\s+(?:(?:opening|sending|passing|forwarding|handing|moving|re-?opening|redirecting)\b[^.!?\n]{0,80}\b(?:in|into|to)\s+${TARGET_WORKER}|(?:opening|starting|creating|spinning up|kicking off|launching|asking)\s+${TARGET_WORKER}))`,
  "i",
);
const HANDBACK_NEGATION = /(?:don't|do not|never|avoid|cannot|can't|couldn't|unable to|won't|wouldn't|shouldn't|didn't)\s+$/i;

/**
 * Null unless the message tells the user to open, start, or send work to another worker or chat themselves instead of using `dork_create`.
 * Code blocks, inline code and quoted phrases are ignored. Silence, `(pass)`, always stands.
 */
export function handBackReason(message: string): string | null {
  if (SILENT_REPLY.test(message)) return null;
  const plain = message
    .replace(/\u2019/g, "'")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"\n]*"/g, " ");
  for (const part of plain.split(/[.!?;\n]+|,\s+(?=so\b|please\b|just\b|then\b|go ahead\b)/i)) {
    const clause = part.trim();
    if (!clause) continue;
    const m = WORKER_HANDBACK.exec(clause);
    if (!m) continue;
    if (HANDBACK_NEGATION.test(clause.slice(0, m.index))) continue;
    return (
      `Your message tells the user to open or message another worker themselves ("${m[0].trim().slice(0, 100)}"). ` +
      "Never hand work back when a tool can do it: call dork_create yourself (passing `repo` when the request belongs in another " +
      'repository, or `target: "local"` for their computer) and tell the user what you started. Keep the ask only if you truly cannot ' +
      "start it (for example, no matching repository exists or it is unclear which repository they mean)."
    );
  }
  return null;
}

/**
 * Every reason a texting dork's final message goes back to it for a rewrite, joined, or null when it stands: the budget (`brevityReason`),
 * an acknowledgement a reaction would carry (`ackReason`), the voice (`tellReason`), a closing ask for a step it could take (`askReason`),
 * and telling the user to open or message another worker themselves (`handBackReason`). One check for every runtime: the bridge's Stop hook
 * (infra/bridge hooks.ts) and the Pi brain's `onYield` hook (apps/cloud brainVoice.ts) both send a reply back once with this text.
 */
export function voiceReason(message: string): string | null {
  return [brevityReason(message), ackReason(message), tellReason(message), askReason(message), handBackReason(message)].filter(Boolean).join("\n\n") || null;
}

/** Short names a dork gets when it is started without one (an automation, the API): a name, never its first message. */
export const DORK_NAMES = [
  "Dove",
  "Juno",
  "Pip",
  "Wren",
  "Milo",
  "Nova",
  "Fig",
  "Otis",
  "Luna",
  "Bean",
  "Moss",
  "Kit",
  "Olive",
  "Rook",
  "Sage",
  "Remy",
  "Iris",
  "Poppy",
  "Bo",
  "Echo",
  "Maple",
  "Ziggy",
  "Clover",
  "Hazel",
] as const;

/** Names a member's base dork gets (the one every account starts with): birds, never Dove (the shots' and docs' sample dork). */
export const BASE_DORK_NAMES = ["Wren", "Finch", "Robin", "Pip", "Lark", "Kestrel", "Heron", "Sparrow", "Swift", "Plover", "Ibis", "Tern"] as const;

/** A bird name for a base dork that no dork in the org wears yet, picked at random; past the list, one with a number after it. */
export function baseDorkName(taken: Iterable<string>, random: () => number = Math.random): string {
  const used = new Set([...taken].map((t) => t.trim().toLowerCase()));
  const free = BASE_DORK_NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (free.length) return free[Math.floor(random() * free.length)]!;
  const base = BASE_DORK_NAMES[Math.floor(random() * BASE_DORK_NAMES.length)]!;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

/** A short name the owner's other dorks do not wear yet (picked at random among those), else one with a number after it. */
export function freshDorkName(taken: Iterable<string>, random: () => number = Math.random): string {
  const used = new Set([...taken].map((t) => t.trim().toLowerCase()));
  const free = DORK_NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (free.length) return free[Math.floor(random() * free.length)]!;
  const base = DORK_NAMES[Math.floor(random() * DORK_NAMES.length)]!;
  for (let i = 2; ; i++) if (!used.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}
