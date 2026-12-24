import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock("../../src/runtime/events", () => ({ listEvents: async () => ({ events: [], hasMore: false }) }));
vi.mock("../../src/runtime/lifecycle", () => ({
  getSession: async (env: { DB: { prepare: (sql: string) => { bind: (...args: unknown[]) => { first: () => Promise<unknown> } } } }, id: string) =>
    env.DB.prepare("select * from runtime_sessions where id = ?").bind(id).first(),
}));
vi.mock("../../src/runtime/jobs", () => ({
  boatOptionsFor: async () => {
    throw new Error("should not call Boat for a Pi dork");
  },
}));
vi.mock("../../src/runtime/builds", () => ({ buildVarValues: async () => ({}) }));
vi.mock("../../src/runtime/mcp", () => ({ mcpServerConfigs: async () => [] }));
vi.mock("../../src/runtime/secrets", () => ({ secretNames: async () => [], getSecret: async () => undefined }));
vi.mock("../../src/runtime/agentAccounts", () => ({ ownSignInValues: async () => [] }));

const { debugOp } = await import("../../src/runtime/debugging");
import type { SessionRow } from "../../src/runtime/lifecycle";

function fakeDb(session: Record<string, unknown>) {
  return {
    prepare(sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            first: async () => (sql.includes("from runtime_sessions") ? session : sql.includes("count(*)") ? { n: 0 } : null),
            all: async () => ({ results: [] }),
          };
        },
      };
    },
  };
}

describe("debug_inspect for Pi dorks", () => {
  it("inspects DorkBrain directly instead of calling Boat, and scrubs secrets from brain telemetry", async () => {
    const inspectedIds: string[] = [];
    const session: Record<string, unknown> = {
      id: "sess-pi-1",
      org_id: "org-1",
      title: "Kestrel",
      state: "working",
      archived: 0,
      deleting: 0,
      provider: "pi",
      mode: "nerd",
      model: "claude-opus-5-5",
      repo: null,
      branch: null,
      box_id: "pi:sess-pi-1",
      box_provider: null,
      build_id: null,
      last_error: null,
      created_at: 1_700_000_000_000,
      last_activity_at: 1_700_000_100_000,
      bridge_connected_at: null,
      bridge_seen_at: null,
      op_gen: 1,
      queued: 0,
      queue_hold: 0,
      account_user_id: null,
    };

    const env = {
      DB: fakeDb(session),
      DORK_BRAIN: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: (id: { toString: () => string }) => ({
          inspect: async () => {
            inspectedIds.push(id.toString());
            return {
              model: "anthropic/claude-opus-5-5",
              maxTurns: 40,
              turnStartedAt: "2026-12-24T22:55:00.000Z",
              stopped: false,
              nextAlarmAt: "2026-12-24T22:59:00.000Z",
              heldCount: 0,
              batchedCount: 0,
              workerCount: 0,
              harness: {
                scheduling: "running",
                tasks: [{ id: "14", kind: "pi.tool", tool: "research", state: "sleeping", until: "2026-12-24T22:59:00.000Z" }],
                submissions: [{ id: "2", conversationId: "2", requestId: "research:14", status: "placed" }],
              },
              researchRuns: [
                {
                  taskId: "14",
                  callId: "c1",
                  childId: "2",
                  goal: "Check Amazon MX with sk-ant-api03-abcdefghijklmnopqrstuvwx",
                  status: "timeout",
                  why: "out of time after 4 minutes (3 turns, 4 tool calls, last: web_fetch (error))",
                  startedAt: "2026-12-24T22:55:00.000Z",
                  deadlineAt: "2026-12-24T22:59:00.000Z",
                  endedAt: "2026-12-24T22:59:00.000Z",
                  durationMs: 240_000,
                  turns: 3,
                  toolCalls: 4,
                  lastTool: "web_fetch (error)",
                },
              ],
              recentTurns: [],
            };
          },
        }),
      },
    };

    const out = (await debugOp(env as never, session as unknown as SessionRow, { action: "inspect" })) as {
      box: { boxId: string; provider: string; brain: { researchRuns: { goal: string; status: string; lastTool: string }[]; harness: { tasks: { state: string }[] } } };
    };

    expect(inspectedIds).toEqual(["sess-pi-1"]);
    expect(out.box.provider).toBe("pi");
    expect(out.box.boxId).toBe("pi:sess-pi-1");
    expect(out.box.brain.harness.tasks[0]?.state).toBe("sleeping");
    expect(out.box.brain.researchRuns[0]?.status).toBe("timeout");
    expect(out.box.brain.researchRuns[0]?.lastTool).toBe("web_fetch (error)");
    // Secret token shape in the goal must be scrubbed.
    expect(out.box.brain.researchRuns[0]?.goal).toBe("Check Amazon MX with [redacted]");
  });
});
