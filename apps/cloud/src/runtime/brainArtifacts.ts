// A pi dork's artifacts (docs/research/dork-product-model-2026.md, the curve's step 4): a document or a table its brain wrote and kept
// with `artifact_save` (brainTools.ts). Stored in D1 per session, shown in the thread as a card (a `dorks_artifact` tool_use event the
// brain writes, ARTIFACT_TOOL in @dorks/shared) and listed in Details › Artifacts, which reads one with
// GET /api/dorks/:id/artifacts/:artifactId (api.ts).
import type { ArtifactCard, ArtifactKind, BrainArtifact } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

type Row = { id: string; title: string; kind: ArtifactKind; content: string; created_at: number };

/** The card's summary: the first words of the text, without Markdown's marks. */
export function summaryOf(content: string, max = 160) {
  const plain = content
    .replace(/^\s*#{1,6}\s+.*$/m, "") // the title is on the card already
    .replace(/[#*_`>|]/g, " ")
    .replace(/-{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? plain.slice(0, max - 1).trimEnd() + "…" : plain;
}

/** Saves the artifact once per call (`key`): a rerun of the same call returns the row the first run made. */
export async function saveArtifact(
  env: RuntimeEnv,
  s: { org_id: string; id: string },
  a: { title: string; kind: ArtifactKind; content: string },
  key: string,
): Promise<ArtifactCard & { created: boolean }> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const r = await env.DB.prepare(
    "insert into brain_artifacts (id, org_id, session_id, call_key, title, kind, content, created_at) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (session_id, call_key) do nothing",
  )
    .bind(id, s.org_id, s.id, key, a.title, a.kind, a.content, Date.now())
    .run();
  const row = await env.DB.prepare("select id, title, kind, content, created_at from brain_artifacts where session_id = ? and call_key = ?").bind(s.id, key).first<Row>();
  if (!row) throw new Error("the artifact was not saved");
  return { id: row.id, title: row.title, kind: row.kind, summary: summaryOf(row.content), created: (r.meta?.changes ?? 0) > 0 };
}

/** The session's artifacts, newest first, without their content (the dork view's list). */
export async function listArtifacts(env: RuntimeEnv, sessionId: string): Promise<(ArtifactCard & { createdAt: number })[]> {
  const { results } = await env.DB.prepare("select id, title, kind, content, created_at from brain_artifacts where session_id = ? order by created_at desc limit 100").bind(sessionId).all<Row>();
  return results.map((r) => ({ id: r.id, title: r.title, kind: r.kind, summary: summaryOf(r.content), createdAt: r.created_at }));
}

export async function getArtifact(env: RuntimeEnv, sessionId: string, id: string): Promise<BrainArtifact | null> {
  const r = await env.DB.prepare("select id, title, kind, content, created_at from brain_artifacts where session_id = ? and id = ?").bind(sessionId, id).first<Row>();
  return r ? { id: r.id, title: r.title, kind: r.kind, summary: summaryOf(r.content), content: r.content, createdAt: r.created_at } : null;
}

export const deleteSessionArtifacts = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from brain_artifacts where session_id = ?").bind(sessionId);
