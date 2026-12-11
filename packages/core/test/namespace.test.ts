import { describe, expect, it } from "vite-plus/test";
import { BoxNotFoundError } from "../src/box";
import { instanceOf, MAC_BOOTSTRAP, MAC_SHAPE, namespaceMacBox, NamespaceError, nsBoxId } from "../src/namespace";
import { limrunClient, LimrunError } from "../src/limrun";

// Contract tests against a fake of Namespace's Connect JSON API, shaped after the public proto
// (namespace.cloud.compute.v1beta, the TypeScript SDK's compute_pb.ts and command_pb.ts).

type Call = { url: string; method: string; headers: Record<string, string>; body: any };

function fakeNamespace(o: { bootSteps?: number; exitCode?: number; existing?: boolean } = {}) {
  const calls: Call[] = [];
  const instances = new Map<string, { status: string; labels: { name: string; value: string }[]; describes: number }>();
  if (o.existing) instances.set("old1", { status: "RUNNING", labels: [{ name: "dorks-box", value: "s1" }], describes: 99 });
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body });
    const method = url.split("/").pop();
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (method === "ListInstances") return json({ instances: [...instances.entries()].map(([instanceId, i]) => ({ instanceId, status: i.status, labels: i.labels })) });
    if (method === "CreateInstance") {
      instances.set("inst1", { status: "CREATING", labels: body.labels, describes: 0 });
      return json({ metadata: { instanceId: "inst1", status: "CREATING" }, instanceUrl: "https://cloud.namespace.so/i/inst1" });
    }
    if (method === "DescribeInstance") {
      const i = instances.get(body.instanceId);
      if (!i) return json({ code: "not_found", message: "instance not found" }, 404);
      i.describes++;
      if (i.status === "CREATING" && i.describes > (o.bootSteps ?? 1)) i.status = "RUNNING";
      return json({ metadata: { instanceId: body.instanceId, status: i.status }, extendedMetadata: i.status === "RUNNING" ? { commandServiceEndpoint: "cmd.us.namespaceapis.com" } : {} });
    }
    if (method === "RunCommandSync") return json({ exitCode: o.exitCode ?? 0, stdout: btoa("started"), stderr: btoa("line1\nnpm broke") });
    if (method === "DestroyInstance") {
      if (!instances.has(body.instanceId)) return json({ code: "not_found", message: "gone" }, 404);
      instances.get(body.instanceId)!.status = "DESTROYED";
      return json({});
    }
    return json({ code: "unimplemented", message: method }, 501);
  }) as typeof globalThis.fetch;
  return { fetch, calls, instances };
}

const CREATE = { name: "s1", initCommand: "dorks-bridge", generation: 2, env: { DORK_ID: "s1", BRIDGE_SECRET: "sek", DORKS_WORKER_URL: "https://w.example" } };

function box(f: ReturnType<typeof fakeNamespace>, stages: string[] = []) {
  return namespaceMacBox({
    token: "ns-token",
    scope: "dorks-cloud:org1",
    maxDurationMs: 2 * 3600_000,
    fetch: f.fetch,
    sleep: async () => {},
    now: () => Date.UTC(2026, 11, 11, 12),
    bootstrap: async () => ({ bridgeUrl: "https://w.example/v1/bridge-bundle/abc?sig=x", bridgeSha256: "f".repeat(64) }),
    onStage: (s) => void stages.push(s),
  });
}

describe("namespaceMacBox", () => {
  it("creates a macOS instance with a deadline, waits for it, bootstraps the bridge and reports its stages", async () => {
    const f = fakeNamespace({ bootSteps: 2 });
    const stages: string[] = [];
    const allocated: string[] = [];
    const { id } = await box(f, stages).createFromSnapshot("", { ...CREATE, onAllocated: async (b) => (allocated.push(b), true) });
    expect(id).toBe("ns:inst1");
    expect(allocated).toEqual(["ns:inst1"]);
    expect(stages).toEqual(["requesting", "booting", "installing", "starting"]);
    const create = f.calls.find((c) => c.url.endsWith("/CreateInstance"))!;
    expect(create.url).toBe("https://us.compute.namespaceapis.com/namespace.cloud.compute.v1beta.ComputeService/CreateInstance");
    expect(create.method).toBe("POST");
    expect(create.headers.authorization).toBe("Bearer ns-token");
    expect(create.headers["connect-protocol-version"]).toBe("1");
    expect(create.body.shape).toMatchObject({
      ...MAC_SHAPE,
      selectors: [
        { name: "macos.version", value: "26.x" },
        { name: "image.with", value: "xcode-26" },
      ],
    });
    expect(create.body.deadline).toBe("2026-12-11T14:00:00.000Z");
    expect(create.body.labels).toEqual([
      { name: "dorks-scope", value: "dorks-cloud:org1" },
      { name: "dorks-box", value: "s1" },
      { name: "dorks-gen", value: "2" },
    ]);
    const run = f.calls.find((c) => c.url.endsWith("/RunCommandSync"))!;
    expect(run.url).toBe("https://cmd.us.namespaceapis.com/namespace.cloud.compute.v1beta.CommandService/RunCommandSync");
    expect(run.body.instanceId).toBe("inst1");
    expect(run.body.command.command).toEqual(["/bin/bash", "-c", MAC_BOOTSTRAP]);
    const env = Object.fromEntries(run.body.command.envVars.map((v: { name: string; value: string }) => [v.name, v.value]));
    expect(env).toMatchObject({ DORK_ID: "s1", BRIDGE_SECRET: "sek", DORKS_BRIDGE_URL: "https://w.example/v1/bridge-bundle/abc?sig=x", DORKS_BRIDGE_SHA256: "f".repeat(64) });
  });

  it("adopts the instance a retried create already made (same scope, box and generation)", async () => {
    const f = fakeNamespace({ existing: true });
    const { id } = await box(f).createFromSnapshot("", CREATE);
    expect(id).toBe("ns:old1");
    expect(f.calls.some((c) => c.url.endsWith("/CreateInstance"))).toBe(false);
    const list = f.calls.find((c) => c.url.endsWith("/ListInstances"))!;
    expect(list.body.labelFilter).toContainEqual({ name: "dorks-gen", value: "2", op: "EQUAL" });
  });

  it("skips the bootstrap of a superseded create", async () => {
    const f = fakeNamespace();
    await box(f).createFromSnapshot("", { ...CREATE, onAllocated: async () => false });
    expect(f.calls.some((c) => c.url.endsWith("/RunCommandSync"))).toBe(false);
  });

  it("fails with the end of the setup's stderr when the bootstrap exits non-zero", async () => {
    const f = fakeNamespace({ exitCode: 3 });
    await expect(box(f).createFromSnapshot("", CREATE)).rejects.toThrow(/exit 3.*npm broke/);
  });

  it("destroys the VM on pause and delete, and a destroyed one is not found on resume (the lifecycle replaces it)", async () => {
    const f = fakeNamespace();
    const b = box(f);
    const { id } = await b.createFromSnapshot("", CREATE);
    await b.resume(id);
    await b.pause(id);
    expect(f.calls.filter((c) => c.url.endsWith("/DestroyInstance")).map((c) => c.body)).toEqual([{ instanceId: "inst1", reason: "Dorks: the worker went to sleep" }]);
    await expect(b.resume(id)).rejects.toBeInstanceOf(BoxNotFoundError);
    // Idempotent: deleting what is gone is fine.
    f.instances.delete("inst1");
    await b.delete(id);
    await expect(b.resume(id)).rejects.toBeInstanceOf(BoxNotFoundError);
  });

  it("names its boxes ns:<instance> and refuses others", () => {
    expect(instanceOf(nsBoxId("abc"))).toBe("abc");
    expect(() => instanceOf("mac:x:y")).toThrow(BoxNotFoundError);
  });

  it("surfaces Connect errors without the response body", async () => {
    const fetch = (async () => new Response(JSON.stringify({ code: "permission_denied", message: "token lacks scope", details: [{ secret: "x" }] }), { status: 403 })) as typeof globalThis.fetch;
    const b = namespaceMacBox({ token: "t", scope: "s", maxDurationMs: 1, fetch, bootstrap: async () => ({ bridgeUrl: "" }) });
    const err = await b.createFromSnapshot("", CREATE).catch((e) => e);
    expect(err).toBeInstanceOf(NamespaceError);
    expect(err).toMatchObject({ status: 403, code: "permission_denied", message: "namespace: token lacks scope" });
  });
});

describe("MAC_BOOTSTRAP", () => {
  it("keeps the bridge secret out of the launchd job's environment and starts the bridge as a job", () => {
    expect(MAC_BOOTSTRAP).toContain("BRIDGE_SECRET_FILE=");
    expect(MAC_BOOTSTRAP).not.toMatch(/echo .*export .*BRIDGE_SECRET='/);
    expect(MAC_BOOTSTRAP).toContain("launchctl submit -l dorks.bridge");
    expect(MAC_BOOTSTRAP).toContain("DORKS_RUNTIME=mac");
    expect(MAC_BOOTSTRAP).toContain("${DORKS_BRIDGE_SHA256:-}");
  });
});

describe("limrunClient", () => {
  function fakeLimrun() {
    const calls: Call[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes("/v1/ios_instances/gone")) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      if (url.includes("/v1/ios_instances") && init?.method === "POST")
        return Response.json({
          metadata: { id: "ios_1" },
          status: { state: "ready", apiUrl: "https://d.limrun.net/ios_1", token: "lim_tok", mcpUrl: "https://d.limrun.net/ios_1/mcp", signedStreamUrl: "https://console.limrun.com/stream#t" },
        });
      if (url.endsWith("/v1/assets")) return Response.json({ id: "a1", name: init?.body ? JSON.parse(String(init.body)).name : "", signedUploadUrl: "https://up", signedDownloadUrl: "https://down" });
      if (url.includes("/v1/ios_instances/") && init?.method === "DELETE") return Response.json({});
      return new Response(JSON.stringify({ message: "nope" }), { status: 400 });
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  }

  it("creates a ready simulator with labels and both timeouts, with the key as a bearer", async () => {
    const f = fakeLimrun();
    const lim = limrunClient({ apiKey: "lim_key", fetch: f.fetch });
    const inst = await lim.createIos({ labels: { "dorks-session": "s1" }, inactivityTimeout: "10m", hardTimeout: "60m" });
    expect(inst.status?.token).toBe("lim_tok");
    expect(f.calls[0]).toMatchObject({
      url: "https://api.limrun.com/v1/ios_instances?wait=true",
      method: "POST",
      body: { metadata: { labels: { "dorks-session": "s1" } }, spec: { model: "iphone", inactivityTimeout: "10m", hardTimeout: "60m" } },
    });
    expect(f.calls[0]!.headers.authorization).toBe("Bearer lim_key");
  });

  it("deletes idempotently (gone is done) and makes app assets for installs", async () => {
    const f = fakeLimrun();
    const lim = limrunClient({ apiKey: "k", fetch: f.fetch });
    await lim.deleteIos("gone");
    await lim.deleteIos("ios_1");
    const asset = await lim.createAppAsset("dorks-s1-app.zip");
    expect(asset).toMatchObject({ signedUploadUrl: "https://up", signedDownloadUrl: "https://down" });
    expect(f.calls.at(-1)!.body).toEqual({ name: "dorks-s1-app.zip", kind: "App", platform: "ios", ttl: "2h" });
    await expect(lim.getIos("x")).rejects.toBeInstanceOf(LimrunError);
  });
});
