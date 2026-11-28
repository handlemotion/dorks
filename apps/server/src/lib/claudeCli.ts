/* eslint-disable no-control-regex -- this file reads a terminal screen: its escape sequences are what the patterns match. */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findOn, localPath } from "./localTools";

// Claude Code's own sign-in for Dorks' Claude token (services/claudeSignIn.ts): `claude setup-token` on this computer. It opens
// claude.ai's sign-in, catches the redirect on a localhost port of its own, and prints a one-year token for the subscription (the
// one `claudeToken` holds). Dorks never calls Anthropic's OAuth itself. The command is an interactive screen that prints nothing
// without a terminal, so it runs in one (Bun's pseudo-terminal), in a throwaway home: nothing is written to the owner's ~/.claude.

const LINK_TIMEOUT_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}/;
// The link is printed as text and as a terminal hyperlink (OSC 8); either is the whole address on a wide enough screen.
// Only once something follows it: output arrives in pieces, and a link cut mid-way would look whole.
const LINK = /https:\/\/claude\.(?:ai|com)\/oauth\/authorize\?[^\s\x07\x1b"']+(?=[\s\x07\x1b"'])/;

export class ClaudeCliError extends Error {}

export interface ClaudeSignIn {
  /** claude.ai's sign-in page. Its redirect goes to the CLI's own listener on this computer. */
  url: string;
  /** Resolves with the token once the owner approved in the browser. */
  done: Promise<string>;
  /**
   * A browser on another computer cannot load the localhost redirect: the address it ended on (the server opens it here), or the
   * code claude.ai showed (typed into the CLI, which asks for one).
   */
  finish(input: string): Promise<void>;
  cancel(): void;
}

/** `claude` on this computer (`DORKS_CLAUDE_BIN`, else the owner's PATH and the usual install directories), or null. */
export async function claudeBin(configured?: string): Promise<string | null> {
  return configured || findOn(await localPath(), "claude");
}

/** Text without terminal escapes, except that a hyperlink's target is kept beside its text. */
const plain = (s: string) =>
  s
    .replace(/\x1b\]8;[^;]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g, " $1 ")
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    // The screen puts words in place with cursor moves, not spaces: a move is a space, any other sequence is nothing.
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[CGHf]/g, " ")
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][A-Z0-9]/g, "");

export async function startClaudeSignIn(bin: string, env: NodeJS.ProcessEnv, get: typeof fetch = fetch): Promise<ClaudeSignIn> {
  const home = mkdtempSync(join(tmpdir(), "dorks-claude-"));
  chmodSync(home, 0o700);
  let out = "";
  let onOutput = () => {};
  const proc = Bun.spawn([bin, "setup-token"], {
    cwd: home,
    env: {
      PATH: env.PATH ?? "",
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      LANG: env.LANG ?? "en_US.UTF-8",
      TERM: "xterm-256color",
      // The server shows the link (the app opens it); the CLI must not open a second browser tab itself.
      BROWSER: "true",
      ...(env.HTTPS_PROXY ? { HTTPS_PROXY: env.HTTPS_PROXY } : {}),
      ...(env.NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS: env.NODE_EXTRA_CA_CERTS } : {}),
    },
    // Wide, so neither the link nor the token is wrapped across lines.
    terminal: {
      cols: 2000,
      rows: 60,
      data(_t, d) {
        out += new TextDecoder().decode(d);
        if (out.length > 200_000) out = out.slice(-100_000);
        onOutput();
      },
    },
  });
  let ended = false;
  const cleanup = () => {
    if (ended) return;
    ended = true;
    proc.kill();
    rmSync(home, { recursive: true, force: true });
  };

  const done = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ClaudeCliError("The Claude sign-in timed out.")), SIGN_IN_TIMEOUT_MS);
    timer.unref();
    const check = () => {
      const text = plain(out);
      const token = text.match(TOKEN)?.[0];
      if (token) {
        clearTimeout(timer);
        return resolve(token);
      }
      // A refused code or sign-in: the CLI says why and waits for Enter to start over, which a new Sign in does instead.
      const refused = text.match(/OAuth error:\s*([^\n\r]+?)\s*(?:Press\s+Enter|[\n\r]|$)/)?.[1];
      if (refused) reject(new ClaudeCliError(refused.replace(/\s+/g, " ").trim()));
    };
    onOutput = check;
    void proc.exited.then(() => {
      check();
      reject(new ClaudeCliError("Claude Code stopped before the sign-in finished."));
    });
  }).finally(cleanup);
  done.catch(() => {});

  const url = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), LINK_TIMEOUT_MS);
    const prev = onOutput;
    onOutput = () => {
      prev();
      const link = plain(out).match(LINK)?.[0];
      if (link) {
        clearTimeout(timer);
        onOutput = prev;
        resolve(link);
      }
    };
    void done.catch(() => resolve(null));
  });
  if (!url) {
    cleanup();
    throw new ClaudeCliError("Claude Code did not start the sign-in. Run `claude setup-token` in a terminal and paste the token instead.");
  }

  return {
    url,
    done,
    async finish(input: string) {
      const value = input.trim();
      if (!value) throw new ClaudeCliError("Paste the address the browser ended on, or the code claude.ai showed.");
      if (/^https?:\/\//.test(value)) {
        let at: URL;
        try {
          at = new URL(value);
        } catch {
          throw new ClaudeCliError("Paste the whole address from the browser’s address bar.");
        }
        // Only the CLI's own listener on this computer: the server never fetches anything else for the owner.
        if (at.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(at.hostname) || !at.searchParams.get("code"))
          throw new ClaudeCliError("That isn’t the address the Claude sign-in ended on.");
        await get(at.toString(), { redirect: "manual" }).catch(() => {
          throw new ClaudeCliError("The sign-in on this computer is no longer waiting. Start it again.");
        });
        return;
      }
      // The code claude.ai shows when its redirect cannot reach this computer: the CLI reads it at its prompt.
      if (ended || !proc.terminal) throw new ClaudeCliError("The sign-in on this computer is no longer waiting. Start it again.");
      proc.terminal.write(`${value}\r`);
    },
    cancel: cleanup,
  };
}
