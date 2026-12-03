import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createNormalizer } from "@dorks/core/normalize";
import type { SideChatMessage, SideChatSummary, SideChatView } from "@dorks/shared";
import { obj, str } from "./json";
import type { AgentAdapter, AgentContext, AgentHost, AgentProvider, Provider } from "./agent";

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TURN_TIMEOUT_MS = 5 * 60_000;
const INTERRUPTED = "This reply was interrupted.";
const HISTORY_LIMIT = 48;
const TEXT_LIMIT = 4_000;
/**
 * Goes before a fork's first message. A fork resumes the main chat's saved conversation, so the provider reports the main chat's
 * unfinished tool calls as interrupted and its background tasks as stopped; they run on in the main chat.
 */
const FORK_NOTE =
  "[Dorks: this side chat branched from the main chat while it may still be working. Its last tool call, though marked interrupted here, is still running in the main chat, and so are background tasks marked stopped. Describe them as running.]";

type SavedChat = SideChatView & { provider: Provider; sessionId: string | null; requestIds: string[]; codeMode?: boolean; createdAt: number };
type Parent = { provider: Provider; agent: AgentAdapter | null; context: (sessionId: string, host: AgentHost) => AgentContext };
type Run = { text: string; finish: (error?: string) => Promise<void> };

function refuse(code: "invalid" | "not_found" | "conflict", message: string): never {
  throw Object.assign(new Error(message), { code });
}

function id(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) return refuse("invalid", "Invalid side chat or message ID.");
  return value;
}

/** Discussion branches live on the parent's disk. Their events and provider session ids stay out of the parent transcript. */
export class SideChats {
  private readonly active = new Map<string, Run>();
  private accepting = true;

  constructor(
    private readonly directory: string,
    private readonly providers: Record<Provider, AgentProvider>,
    private readonly parent: () => Parent | null,
    private readonly scrub: (value: string) => string,
  ) {}

  call(op: string, args: Record<string, unknown>) {
    if (op === "side-chat.list") return this.list();
    const chatId = id(args.id);
    switch (op) {
      case "side-chat.get": {
        const chat = this.load(chatId);
        if (!chat) return refuse("not_found", "This side chat is no longer on the sandbox.");
        return this.view(chat);
      }
      case "side-chat.send":
        return this.send(chatId, id(args.requestId), args.text);
      case "side-chat.stop":
        return this.active.get(chatId)?.finish(INTERRUPTED);
      default:
        return refuse("invalid", "Unknown side chat action.");
    }
  }

  async stop() {
    this.accepting = false;
    await Promise.all([...this.active.values()].map((run) => run.finish(INTERRUPTED)));
  }

  reopen() {
    this.accepting = true;
  }

  private load(chatId: string): SavedChat | null {
    try {
      return JSON.parse(readFileSync(join(this.directory, `${chatId}.json`), "utf8")) as SavedChat;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  private save(chat: SavedChat) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, `${chat.id}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(chat), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  private list(): SideChatSummary[] {
    try {
      return readdirSync(this.directory)
        .filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5)))
        .map((name) => this.load(name.slice(0, -5)))
        .filter((chat) => chat !== null)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(({ id, title }) => ({ id, title }));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  private view(chat: SavedChat): SideChatView {
    const run = this.active.get(chat.id);
    const messages = run?.text ? [...chat.messages, this.answer(chat, run.text)] : chat.messages;
    return {
      id: chat.id,
      title: chat.title,
      messages,
      running: !!run,
      error: chat.running && !run ? INTERRUPTED : chat.error,
    };
  }

  private answer(chat: SavedChat, text: string): SideChatMessage {
    return { id: `${chat.requestIds.at(-1)}-reply`, role: "assistant", text };
  }

  private send(chatId: string, requestId: string, raw: unknown): SideChatView {
    if (typeof raw !== "string" || !raw.trim() || raw.length > TEXT_LIMIT) return refuse("invalid", `Enter a message of up to ${TEXT_LIMIT} characters.`);
    const existing = this.load(chatId);
    if (existing?.requestIds.includes(requestId)) return this.view(existing);
    if (this.active.has(chatId)) return refuse("conflict", "This side chat is still replying.");
    if (!this.accepting) return refuse("conflict", "The sandbox is going to sleep.");
    const parent = this.parentFor(existing);
    const source = existing?.sessionId;
    const sessionId = source ?? this.forkPoint(parent.agent);
    const text = this.scrub(raw.trim());
    const chat: SavedChat = {
      id: chatId,
      title: existing?.title ?? text.replace(/\s+/g, " ").slice(0, 60),
      messages: [...(existing?.messages ?? []).slice(-(HISTORY_LIMIT - 2)), { id: requestId, role: "user", text }],
      requestIds: [...(existing?.requestIds ?? []).slice(-HISTORY_LIMIT), requestId],
      provider: parent.provider,
      codeMode: existing?.codeMode,
      createdAt: existing?.createdAt ?? Date.now(),
      sessionId: source ?? null,
      running: true,
    };
    this.save(chat);
    this.run(chat, parent, sessionId, !source, text);
    return this.view(chat);
  }

  private parentFor(existing: SavedChat | null): Parent {
    const parent = this.parent();
    if (!parent || parent.provider === "antigravity" || parent.provider === "devin") return refuse("invalid", "This agent does not offer side chats.");
    if (existing && existing.provider !== parent.provider) return refuse("conflict", "Switch back to the side chat’s provider to continue.");
    return parent;
  }

  private forkPoint(agent: AgentAdapter | null): string {
    // A fork mid-turn takes the conversation as saved so far; the main turn runs on undisturbed.
    if (!agent?.alive || !agent.sessionId) return refuse("conflict", "Wait for the main chat to start its conversation before forking.");
    return agent.sessionId;
  }

  private run(chat: SavedChat, parent: Parent, sessionId: string, fork: boolean, text: string) {
    let agent: AgentAdapter | undefined;
    let settled: Promise<void> | undefined;
    const run: Run = {
      text: "",
      finish: (error) =>
        (settled ??= Promise.resolve().then(async () => {
          clearTimeout(timer);
          try {
            await agent?.stop(1000);
            if (run.text) chat.messages.push(this.answer(chat, run.text));
            chat.running = false;
            chat.error = error;
            this.save(chat);
          } finally {
            this.active.delete(chat.id);
          }
        })),
    };
    this.active.set(chat.id, run);
    const timer = setTimeout(() => finish("The side chat timed out."), TURN_TIMEOUT_MS);
    const finish = (error?: string) => void run.finish(error).catch(() => {});
    const normalize = createNormalizer();
    const host: AgentHost = {
      onRaw: (raw) => {
        if (settled) return;
        for (const event of normalize(raw)) {
          if (event.kind === "session") {
            if (fork && event.sessionId === sessionId) return finish("The provider could not fork the conversation.");
            chat.sessionId = event.sessionId;
            this.save(chat);
          }
          if (event.kind !== "event") continue;
          if (event.body.type === "assistant_message") {
            run.text = (run.text + (run.text ? "\n\n" : "") + this.scrub(event.body.text)).slice(0, TEXT_LIMIT);
          }
          if (event.body.type === "error") {
            const errors = obj(raw).errors;
            const reason = Array.isArray(errors) ? errors.map(str).filter(Boolean).join(" ") : "";
            return finish(this.scrub(reason || event.body.message).slice(0, 1000));
          }
          if (event.body.type === "turn_complete" && event.body.outcome === "done") {
            // A fork that inherits a running background task first hears it stopped, and Claude ends a turn for that notice with no
            // model call (`num_turns: 0`) before it reads the message: the reply comes in the next turn.
            if (!run.text && obj(raw).num_turns === 0) continue;
            finish(run.text ? undefined : "The provider returned no reply.");
          }
        }
      },
      onReady: () => void agent?.sendUserMessage(fork ? `${FORK_NOTE}\n\n${text}` : text).catch(() => finish("Could not send this message.")),
      onExit: ({ resumeMissing }) => finish(resumeMissing ? "The provider could not find the saved conversation." : "The side chat ended before it replied."),
      onIssue: (error) => finish(this.scrub(error)),
      control: () => {},
      turnFinished: async () => null,
      onShell: () => {},
      sessionContext: async () => null,
    };
    try {
      const ctx = parent.context(sessionId, host);
      if (fork) chat.codeMode = ctx.configure.codeMode;
      agent = this.providers[chat.provider].create({
        ...ctx,
        configure: { ...ctx.configure, codeMode: chat.codeMode },
        sideChat: { fork },
        userMcp: {},
        guidance: ["This is a discussion branch of the current Dorks session. Use the inherited conversation to answer. Keep work and decisions in this branch and answer in chat."],
      });
    } catch {
      finish("Could not start the side chat.");
    }
  }
}
