// Runs the mock UI server: `pnpm --filter @dorks/client mock` (Node 24 runs the TypeScript directly).
// Env: MOCK_PORT (default 4747), MOCK_BUILDS=1 to start with two built builds (the sidebar's build groups), MOCK_TOKEN (default "mock-owner-token"), MOCK_CONFIGURED=1 to skip onboarding, MOCK_TICK ms, MOCK_CLOUD=1 to start signed in to the fake Dorks Cloud, MOCK_BOAT_OAUTH=1 for a Teams org's Sign in with Boat,
// MOCK_SLOW='<path regex>:<ms>' to answer matching requests late (the UI's loading states, e.g. '/events$:4000'),
// MOCK_VERIFICATION=ok|near|paused for production-like testing's usage this month on the fake Teams orgs,
// MOCK_ORG_RUNTIME='{"url","token","orgId"}' to list a team the Worker runs, live from real s2 (mock-cloud.ts), MOCK_TEAM=1 to answer as a
// member of a Dorks Teams org (Settings › Connections' team and own subscriptions), MOCK_PI=1 to offer Pi dorks (Settings.piAvailable), MOCK_DICTATION=1 to start with dictation on the reader's own key, =plan included with the plan, =browser not set up on the real provider (the browser's own speech recognition); its Connect dialog takes any key otherwise.
import { startMockServer } from "./mock-server.ts";
import type { MockVerificationUsage } from "./mock-cloud.ts";

const server = await startMockServer({
  port: Number(process.env.MOCK_PORT ?? 4747),
  token: process.env.MOCK_TOKEN ?? "mock-owner-token",
  configured: process.env.MOCK_CONFIGURED === "1",
  builds: process.env.MOCK_BUILDS === "1",
  tick: process.env.MOCK_TICK ? Number(process.env.MOCK_TICK) : undefined,
  cloudSignedIn: process.env.MOCK_CLOUD === "1",
  boatOAuth: process.env.MOCK_BOAT_OAUTH === "1",
  verificationUsage: process.env.MOCK_VERIFICATION as MockVerificationUsage | undefined,
  orgRuntime: process.env.MOCK_ORG_RUNTIME ? JSON.parse(process.env.MOCK_ORG_RUNTIME) : undefined,
  pi: process.env.MOCK_PI === "1",
  dictation: process.env.MOCK_DICTATION === "1" ? "key" : process.env.MOCK_DICTATION === "plan" || process.env.MOCK_DICTATION === "browser" ? process.env.MOCK_DICTATION : false,
  ...(process.env.MOCK_SLOW ? { slow: { path: new RegExp(process.env.MOCK_SLOW.replace(/:\d+$/, "")), ms: Number(/:(\d+)$/.exec(process.env.MOCK_SLOW)?.[1] ?? 3000) } } : {}),
  ...(process.env.MOCK_TEAM === "1" ? { me: { kind: "member" as const, role: "member" as const, plan: "teams" as const, org: "org-team", serverOrg: "org-team" } } : {}),
});
// One JSON line, the same shape as the real server's ready line, so a supervisor can read either.
console.log(JSON.stringify({ ready: true, ui: server.url, mock: true }));
process.on("SIGTERM", () => void server.close().then(() => process.exit(0)));
process.on("SIGINT", () => void server.close().then(() => process.exit(0)));
