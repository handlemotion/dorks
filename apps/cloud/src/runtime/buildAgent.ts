// The `build` bridge op (handlemotion/dorks apps/server services/buildAgent.ts): what the agent's machine_* MCP tools reach. Every
// action is resolved from the authenticated session, so an agent only ever sees or changes a draft of its own session's build; there is
// no build id to forge. Nothing here returns a secret value: views carry plain values only, and logs are redacted when stored.
import { buildView, dorkBuild, draftView, submitDraft, writeDraft } from "./builds";
import { currentBase, runLog, startRunForDork } from "./buildRuns";
import { refuse } from "./buildSpec";
import type { RuntimeEnv } from "./env";

const MAX_LOG_CHARS = 64 * 1024;
type Session = { id: string; org_id: string };

export async function buildOp(env: RuntimeEnv, s: Session, args: Record<string, unknown>): Promise<unknown> {
  switch (args.action) {
    case "get": {
      const b = await dorkBuild(env, s);
      if (!b) return { build: null, draft: null };
      return { build: { ...(await buildView(env, b, await currentBase(env, s.org_id))), drafts: undefined }, draft: await draftView(env, b, s.id) };
    }
    case "draft":
      return writeDraft(env, s, args.draft);
    case "run": {
      const kind = args.kind === "image" ? "image" : args.kind === "trial" || args.kind === undefined ? "trial" : refuse("invalid", "kind must be trial or image");
      return startRunForDork(env, s, kind);
    }
    case "logs":
      return logs(env, s, args);
    case "submit":
      return submitDraft(env, s, args.note);
    default:
      return refuse("invalid", "unknown build action");
  }
}

async function logs(env: RuntimeEnv, s: Session, args: Record<string, unknown>) {
  const b = (await dorkBuild(env, s)) ?? refuse("not_configured", "This session runs on the base machine, not on a build. Propose one with machine_draft first.");
  const runId =
    typeof args.runId === "string" ? args.runId : (await env.DB.prepare("select id from build_runs where build_id = ? order by created_at desc limit 1").bind(b.id).first<{ id: string }>())?.id;
  if (!runId) return refuse("not_found", "This build has no runs yet. Start one with machine_run.");
  const { text, run } = await runLog(env, s.org_id, b.id, runId);
  let lines = text.split("\n");
  if (typeof args.grep === "string" && args.grep) {
    // A plain, case-insensitive substring: a regular expression from the agent would run on the server.
    const needle = args.grep.toLowerCase().slice(0, 200);
    lines = lines.filter((l) => l.toLowerCase().includes(needle));
  }
  const tail = typeof args.tail === "number" && args.tail > 0 ? Math.min(Math.trunc(args.tail), 5000) : 200;
  let out = lines.slice(-tail).join("\n");
  if (out.length > MAX_LOG_CHARS) out = out.slice(-MAX_LOG_CHARS);
  return { run, log: out };
}
