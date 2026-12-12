import { describe, expect, it } from "vite-plus/test";
import { connectView, startConnect, type ConnectHost } from "../src/services/connect";
import { remoteLocalAllowed, type Actor } from "../src/services/team";
import { harness } from "./harness";

// A connect flow makes a provider's credential on the owner's Mac and saves it to a workspace's settings; the answer it gives says where
// it is, never the credential.

const TOKEN = "nsc_tok_SECRET_0123456789";

function host(over: Partial<ConnectHost> = {}, ran: string[] = []) {
  const puts: { org: string; patch: Record<string, string> }[] = [];
  const h: ConnectHost = {
    run: async (command) => {
      ran.push(command);
      if (command.includes("command -v nsc")) return { ok: true, exitCode: 0, output: "/opt/homebrew/bin/nsc\n", truncated: false };
      if (command.includes("auth' 'check-login") || command.includes("check-login")) return { ok: true, exitCode: 0, output: "logged in\n", truncated: false };
      // What nsc prints for --output token (its printTokenJSON): indented JSON, whose last line is "}".
      if (command.includes("'token' 'create'")) return { ok: true, exitCode: 0, output: `{\n  "bearer_token": "${TOKEN}"\n}\n`, truncated: false };
      return { ok: true, exitCode: 0, output: "", truncated: false };
    },
    open: async () => {},
    putSettings: async (org, patch) => void puts.push({ org, patch }),
    hasRuncloudKey: async () => false,
    sleep: async () => {},
    ...over,
  };
  return { h, puts, ran };
}

const settle = async (app: ReturnType<typeof harness>["app"], id: string) => {
  for (let i = 0; i < 50; i++) {
    const v = connectView(app, id)!;
    if (v.status === "done" || v.status === "failed") return v;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error("flow did not settle");
};

describe("namespace connect", () => {
  it("makes a token with the instance grant and saves it with the region, never returning it", async () => {
    const { app } = harness();
    const { h, puts, ran } = host();
    const started = startConnect(app, { provider: "namespace", orgId: "org_1", region: "eu" }, h);
    const done = await settle(app, started.id);
    expect(done).toMatchObject({ provider: "namespace", status: "done", step: "Connected" });
    expect(JSON.stringify(done)).not.toContain(TOKEN);
    expect(puts).toEqual([{ org: "org_1", patch: { namespaceToken: TOKEN, namespaceRegion: "eu" } }]);
    const create = ran.find((c) => c.includes("'token' 'create'"))!;
    expect(create).toContain("'--name'");
    expect(create).toContain("'--output' 'token'");
    expect(create).toContain('"resource_type":"instance"');
  });

  it("installs nsc when it is missing and logs in when the CLI is signed out", async () => {
    const { app } = harness();
    let installed = false;
    const ran: string[] = [];
    const { h, puts } = host(
      {
        run: async (command) => {
          ran.push(command);
          if (command.includes("command -v nsc")) return { ok: true, exitCode: 0, output: installed ? "/usr/local/bin/nsc\n" : "", truncated: false };
          if (command.includes("brew install")) {
            installed = true;
            return { ok: true, exitCode: 0, output: "", truncated: false };
          }
          if (command.includes("check-login")) return { ok: false, exitCode: 1, output: "not logged in", truncated: false };
          if (command.includes("'token' 'create'")) return { ok: true, exitCode: 0, output: TOKEN, truncated: false };
          return { ok: true, exitCode: 0, output: "", truncated: false };
        },
      },
      ran,
    );
    const done = await settle(app, startConnect(app, { provider: "namespace", orgId: "org_1" }, h).id);
    expect(done.status).toBe("done");
    expect(ran.some((c) => c.includes("brew install"))).toBe(true);
    expect(ran.some((c) => c.endsWith("nsc' login"))).toBe(true);
    expect(puts[0]!.patch.namespaceRegion).toBe("us");
  });

  it("fails without leaking the token when the workspace refuses it", async () => {
    const { app } = harness();
    const { h } = host({
      putSettings: async () => {
        throw new Error(`Namespace refused ${TOKEN}`);
      },
    });
    const done = await settle(app, startConnect(app, { provider: "namespace", orgId: "org_1" }, h).id);
    expect(done.status).toBe("failed");
    expect(JSON.stringify(done)).not.toContain(TOKEN);
  });

  it("returns the running flow for the same workspace instead of starting another", () => {
    const { app } = harness();
    const { h } = host({ run: () => new Promise(() => {}) });
    const a = startConnect(app, { provider: "namespace", orgId: "org_1" }, h);
    expect(startConnect(app, { provider: "namespace", orgId: "org_1" }, h).id).toBe(a.id);
    expect(startConnect(app, { provider: "namespace", orgId: "org_2" }, h).id).not.toBe(a.id);
  });

  it("refuses an unknown provider and a bad workspace", () => {
    const { app } = harness();
    expect(() => startConnect(app, { provider: "aws", orgId: "org_1" })).toThrow();
    expect(() => startConnect(app, { provider: "namespace", orgId: "../x" })).toThrow();
  });
});

describe("run cloud connect", () => {
  it("opens the dashboard and finishes when the workspace holds a key", async () => {
    const { app } = harness();
    const opened: string[] = [];
    let polls = 0;
    const { h, puts } = host({ open: async (u) => void opened.push(u), hasRuncloudKey: async () => ++polls > 2 });
    const started = startConnect(app, { provider: "runcloud", orgId: "org_1" }, h);
    expect(await settle(app, started.id)).toMatchObject({ status: "done" });
    expect(opened).toEqual(["https://run.cloud/login"]);
    expect(puts).toEqual([]);
  });
});

describe("the relay's reach", () => {
  const owner: Actor = { kind: "local" };
  it("admits the owner to start and read a flow, nothing else under /api/connect", () => {
    const { app } = harness();
    const id = "0b6c2f4e-8f43-4c5e-9d1a-2a7f3f1c9b10";
    expect(remoteLocalAllowed(app, owner, "POST", "/api/connect")).toBe(false); // the relay admits members only
    const member: Actor = { kind: "member", member: { id: "u_owner", name: "O", email: "o@example.test", org: "o", role: "owner", plan: "local" } };
    app.db.run("UPDATE settings SET cloud_owner = ? WHERE id = 1", JSON.stringify({ id: "u_owner", name: "O" }));
    expect(remoteLocalAllowed(app, member, "POST", "/api/connect")).toBe(true);
    expect(remoteLocalAllowed(app, member, "GET", `/api/connect/${id}`)).toBe(true);
    expect(remoteLocalAllowed(app, member, "GET", "/api/connect")).toBe(false);
    expect(remoteLocalAllowed(app, member, "POST", `/api/connect/${id}`)).toBe(false);
    expect(remoteLocalAllowed(app, member, "DELETE", `/api/connect/${id}`)).toBe(false);
    const other: Actor = { kind: "member", member: { id: "u_other", name: "X", email: "x@example.test", org: "o", role: "owner", plan: "local" } };
    expect(remoteLocalAllowed(app, other, "POST", "/api/connect")).toBe(false);
  });
});
