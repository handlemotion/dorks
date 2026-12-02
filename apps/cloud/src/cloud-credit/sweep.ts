import { closeAccount, hasCloudCredit, type CreditAccount } from "./accounts";
import { enforce } from "./credit";
import { flush, meter } from "./meter";

// The minute cron (wrangler.jsonc triggers): for every cloud credit account, follow the plan (a deleted org loses everything
// on our account; an org that left the cloud plan has its sandboxes stopped and its key revoked), meter minutes into billing,
// and enforce the budget and the concurrency limit.

export async function sweep(env: Env, at = Date.now()) {
  if (!env.BOAT_API_KEY) return;
  const { results } = await env.DB.prepare("select * from cloud_credit_accounts").all<CreditAccount>();
  for (const account of results) {
    try {
      await sweepOne(env, account, at);
    } catch (e) {
      console.error("cloud credit sweep", account.org_id, e instanceof Error ? e.message : e);
    }
  }
  await flush(env);
}

async function sweepOne(env: Env, account: CreditAccount, at: number) {
  const org = await env.DB.prepare('select 1 as ok from "organization" where id = ?').bind(account.org_id).first();
  if (!org) return closeAccount(env, account, { deleteAll: true });
  if (!(await hasCloudCredit(env, account.org_id))) {
    if (account.boat_key_id) await closeAccount(env, account);
    return;
  }
  const metered = await meter(env, account, at);
  if (!metered) return;
  const { stopped, reason } = await enforce(env, account.org_id, metered);
  if (stopped.length) console.log(JSON.stringify({ cloudCredit: "stop", org: account.org_id, reason, stopped: stopped.length }));
}
