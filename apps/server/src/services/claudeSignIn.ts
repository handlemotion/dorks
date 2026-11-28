import { fail, type App } from "../app";
import { claudeBin, startClaudeSignIn, type ClaudeSignIn } from "../lib/claudeCli";
import { readSettings, updateSettings } from "./settings";

// Connecting Claude Code without a terminal (docs/boat.md, "Signing in an agent"): one button in setup, onboarding or Settings. The
// server runs Claude Code's own `claude setup-token` on this computer (lib/claudeCli.ts) and shows its link; once the owner approves,
// the one-year token it prints is saved as `claudeToken`, exactly like a pasted one. Pasting a token stays for a computer without
// Claude Code.

export type ClaudeSignInState = "signed_out" | "signing_in" | "failed";

export interface ClaudeSignInView {
  state: ClaudeSignInState;
  /** signing_in: claude.ai's sign-in page. */
  url?: string;
  /** failed: what went wrong, in plain words. */
  error?: string;
}

interface Attempt {
  view: ClaudeSignInView;
  signIn?: ClaudeSignIn;
  /** Settles once the outcome is recorded: the token saved, or the failure shown. */
  settled?: Promise<void>;
}

const attempts = new WeakMap<App, Attempt>();

function set(app: App, a: Attempt) {
  attempts.set(app, a);
  app.hub.emit({ t: "settings" });
}

/** What setup shows for Claude: null once a token is saved. */
export function claudeSignInView(app: App): ClaudeSignInView | null {
  if (readSettings(app).claudeTokenEnc) return null;
  return attempts.get(app)?.view ?? { state: "signed_out" };
}

/** The Sign in button: returns claude.ai's link to open (the one already open when there is one). Never throws. */
export async function startClaudeSignInFor(app: App): Promise<ClaudeSignInView | null> {
  if (readSettings(app).claudeTokenEnc) return null;
  const now = attempts.get(app);
  if (now?.view.state === "signing_in" && now.view.url) return now.view;
  const attempt: Attempt = { view: { state: "signing_in" } };
  set(app, attempt);
  try {
    const bin = await claudeBin(app.cfg.claudeBin);
    if (!bin) throw new Error("Claude Code isn’t installed on this computer. Install it, or run `claude setup-token` elsewhere and paste the token");
    const signIn = await startClaudeSignIn(bin, process.env);
    if (attempts.get(app) !== attempt) {
      signIn.cancel();
      return claudeSignInView(app);
    }
    const live: Attempt = { signIn, view: { state: "signing_in", url: signIn.url } };
    live.settled = signIn.done.then(
      async (token) => {
        if (attempts.get(app) !== live) return;
        await updateSettings(app, { claudeToken: token });
        attempts.delete(app);
        console.error("claude: signed in with claude.ai");
        app.hub.emit({ t: "settings" });
      },
      (e) => {
        if (attempts.get(app) === live) set(app, { view: { state: "failed", error: messageOf(e) } });
      },
    );
    set(app, live);
  } catch (e) {
    if (attempts.get(app) === attempt) set(app, { view: { state: "failed", error: messageOf(e) } });
  }
  return claudeSignInView(app);
}

/** A browser on another computer: the address it ended on, or the code claude.ai showed. Finishes the sign-in here. */
export async function finishClaudeSignIn(app: App, input: string): Promise<ClaudeSignInView | null> {
  const attempt = attempts.get(app);
  const signIn = attempt?.signIn;
  if (!signIn) return fail("invalid", "No Claude sign-in is waiting. Press Sign in again.");
  try {
    await signIn.finish(input);
  } catch (e) {
    return fail("invalid", messageOf(e));
  }
  // The token comes back once claude.ai accepted the code; a refused one shows as failed.
  await Promise.race([attempt.settled, new Promise((r) => setTimeout(r, 15_000))]);
  return claudeSignInView(app);
}

/** Saving or clearing the token from Settings drops a sign-in in flight. */
export function cancelClaudeSignIn(app: App): void {
  attempts.get(app)?.signIn?.cancel();
  attempts.delete(app);
}

const messageOf = (e: unknown) => {
  const m = e instanceof Error ? e.message : "unknown error";
  return `${m.slice(0, 300)}${/[.!?]$/.test(m) ? "" : "."}`;
};
