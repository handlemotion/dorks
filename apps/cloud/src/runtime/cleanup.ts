// Deleting an org (src/teams.ts afterDeleteOrganization) ends its runtime: every session is destroyed (box, streams, tokens, rows)
// by the usual destroy jobs, and its secrets are deleted once the last of them is done (the destroy jobs need its Boat key).
import type { RuntimeEnv } from "./env";
import { deleteSession } from "./lifecycle";
import { deleteBuild } from "./builds";
import { sendForgets, sendRun } from "./buildRuns";
import { cancelSignIn } from "./antigravity";
import { cancelSignIn as cancelCodexSignIn } from "./codex";

export async function deleteOrgRuntime(env: RuntimeEnv, orgId: string) {
  await env.DB.prepare("insert or ignore into runtime_org_deletions (org_id, created_at) values (?, ?)").bind(orgId, Date.now()).run();
  const { results } = await env.DB.prepare("select id from runtime_sessions where org_id = ?").bind(orgId).all<{ id: string }>();
  for (const { id } of results) await deleteSession(env, id);
  // Its builds: runs cancelled (their sandboxes deleted by their next message), images queued for deletion at Boat.
  const { results: builds } = await env.DB.prepare("select id from builds where org_id = ?").bind(orgId).all<{ id: string }>();
  for (const b of builds) {
    const { image, active } = await deleteBuild(env, orgId, b.id);
    for (const runId of active) await sendRun(env, runId);
    if (image) await sendForgets(env, [image]).catch(() => {});
  }
  // An Antigravity sign-in in flight: its sandbox, while the org's Boat key is still there.
  await cancelSignIn(env, orgId).catch((e) => console.error("cleanup: antigravity sign-in", e instanceof Error ? e.message : e));
  await cancelCodexSignIn(env, orgId).catch((e) => console.error("cleanup: codex sign-in", e instanceof Error ? e.message : e));
  await finishOrgDeletions(env);
  return results.length;
}

/**
 * For each deleted org whose sessions are all gone, and whose build sandboxes and images are deleted at Boat (they need its key): its
 * secrets and build rows, then its row here. Run by the minute cron too.
 */
export async function finishOrgDeletions(env: RuntimeEnv) {
  const { results } = await env.DB.prepare(
    `select org_id from runtime_org_deletions d where not exists (select 1 from runtime_sessions s where s.org_id = d.org_id)
       and not exists (select 1 from build_forgets f where f.org_id = d.org_id)
       and not exists (select 1 from build_runs r where r.org_id = d.org_id and (r.sandbox_id is not null or r.status in ('queued', 'running'))) limit 50`,
  ).all<{ org_id: string }>();
  for (const { org_id } of results)
    await env.DB.batch([
      env.DB.prepare("delete from org_secrets where org_id = ?").bind(org_id),
      // The vault (src/runtime/vault.ts): every item, shared and personal, and the agents' requests.
      env.DB.prepare("delete from vault_items where org_id = ?").bind(org_id),
      env.DB.prepare("delete from vault_requests where org_id = ?").bind(org_id),
      env.DB.prepare("delete from org_data_sources where org_id = ?").bind(org_id),
      // Prod-like setup (src/prodlike/setup.ts): the Neon connection, builds and OAuth states. What is in the customer's Neon stays theirs.
      env.DB.prepare("delete from org_prodlike where org_id = ?").bind(org_id),
      env.DB.prepare("delete from prodlike_builds where org_id = ?").bind(org_id),
      env.DB.prepare("delete from build_prodlike where org_id = ?").bind(org_id),
      env.DB.prepare("delete from prodlike_oauth_states where org_id = ?").bind(org_id),
      env.DB.prepare("delete from org_mcp_servers where org_id = ?").bind(org_id),
      env.DB.prepare("delete from org_mcp_oauth_pending where org_id = ?").bind(org_id),
      env.DB.prepare("delete from org_skill_chunks where org_id = ?").bind(org_id),
      env.DB.prepare("delete from org_skills where org_id = ?").bind(org_id),
      env.DB.prepare("delete from build_runs where org_id = ?").bind(org_id),
      env.DB.prepare("delete from build_defaults where org_id = ?").bind(org_id),
      env.DB.prepare("delete from antigravity_sign_ins where org_id = ?").bind(org_id),
      env.DB.prepare("delete from antigravity_models where org_id = ?").bind(org_id),
      env.DB.prepare("delete from codex_sign_ins where org_id = ?").bind(org_id),
      env.DB.prepare("delete from codex_models where org_id = ?").bind(org_id),
      env.DB.prepare("delete from codex_refresh where org_id = ?").bind(org_id),
      env.DB.prepare("delete from runtime_org_deletions where org_id = ?").bind(org_id),
    ]);
  return results.length;
}
