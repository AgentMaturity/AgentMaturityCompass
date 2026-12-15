import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { governedTurnProbe } from "../scripts/deploy/governed-turn-probe.mjs";
import { read, root } from "./helpers/deployPackFixtures.js";

type Handler = (req: IncomingMessage, body: any) => { status: number; body?: unknown; headers?: Record<string, string> };
const servers: Server[] = [];
const dirs: string[] = [];

async function stub(routes: Record<string, Handler>): Promise<string> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; });
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://stub").pathname;
      const key = Object.keys(routes).find((pattern) => new RegExp(`^${req.method} ${pattern}$`).test(`${req.method} ${path}`));
      const answer = key ? routes[key]!(req, text ? JSON.parse(text) : undefined) : { status: 404, body: { ok: false } };
      res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
      res.end(JSON.stringify(answer.body ?? {}));
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ok = () => ({ status: 200, body: { status: "OK" } });
const newTask = () => ({ taskId: "task-00000001", sessionId: "session-probe", revision: 1,
  agentId: "default", provider: "stub", tools: "none", maxSteps: 1, maxTokens: 64,
  clientRequestId: "", lastClientRequestId: "" });
const scope = { scope: "complete-ledger", unfinalizedSessions: [] };
const csrf = "a".repeat(64);
const authRoutes: Record<string, Handler> = {
  "/healthz": ok, "/readyz": ok,
  "/auth/login": () => ({ status: 200, body: { ok: true }, headers: { "set-cookie": "amc_session=s1; HttpOnly" } }),
  "/auth/me": () => ({ status: 200, body: { nativeCsrfToken: csrf, roles: ["OPERATOR"] } })
};
const options: Handler = () => ({ status: 200, body: { ok: true, data: { agentId: "default", executionBlocked: false, providers: [{ id: "stub" }] } } });

function governedServer(verification: string, seen: string[] = [], submitted = newTask()): Record<string, Handler> {
  return {
    ...authRoutes,
    "/api/v1/native-tasks/options": options,
    "/api/v1/native-tasks": (req, body) => {
      seen.push(`${req.headers["x-amc-native-intent"]}|${req.headers["x-amc-native-csrf"]}|${req.headers.cookie}|${body.provider}|${body.tools}`);
      submitted.clientRequestId = submitted.lastClientRequestId = body.clientRequestId;
      return { status: 202, body: { ok: true, data: { ...submitted } } };
    },
    "/api/v1/native-tasks/task-00000001": () => ({ status: 200, body: { ok: true, data: { task: { ...submitted, state: "idle" } } } }),
    "/api/v1/native-tasks/task-00000001/verify": (_req, body) => ({ status: 200, body: { ok: true, data: { ...submitted, state: "closed", revision: body.expectedRevision, verification,
      verificationScope: verification === "anchored-prefix" ? { scope: "verified-prefix", unfinalizedSessions: ["gw-1"] }
        : verification === "externally-anchored" ? { scope: "complete-ledger", unfinalizedSessions: [] } : null } } })
  };
}

describe("governed-turn probe", () => {
  it("liveness-only server is not verified: 200 on /healthz and /readyz, 503 on native tasks", async () => {
    const native503: Handler = () => ({ status: 503, body: { ok: false, error: "Native tasks require an authenticated Studio workspace." } });
    const base = await stub({ ...authRoutes, "/api/v1/native-tasks.*": native503 });
    const result = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 });
    expect(result.status).toBe("failed");
    expect(result.steps.find((s: { id: string }) => s.id === "readyz").status).toBe("passed");
    expect(result.failedStep).toBe("options");

    // The CLI exits non-zero on the same server and prints status "failed".
    const dir = mkdtempSync(join(tmpdir(), "amc-probe-")); dirs.push(dir);
    writeFileSync(join(dir, "user"), "u\n"); writeFileSync(join(dir, "pass"), "p\n");
    const cli = await promisify(execFile)(process.execPath, ["scripts/deploy/governed-turn-probe.mjs", "--base-url", base,
      "--username-file", join(dir, "user"), "--password-file", join(dir, "pass"), "--timeout-ms", "5000"], { cwd: root })
      .then(() => ({ code: 0, stdout: "" }), (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }));
    expect(cli.code).toBe(1);
    expect(JSON.parse(cli.stdout).status).toBe("failed");
    expect(cli.stdout).not.toContain("\"p\"");
  });

  it("verifies only a completed stub turn whose evidence Studio verified", async () => {
    const seen: string[] = [];
    const base = await stub(governedServer("externally-anchored", seen));
    const result = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 });
    expect(result.status).toBe("verified");
    expect(result.steps.map((s: { id: string; status: string }) => `${s.id}=${s.status}`)).toEqual(
      ["healthz", "readyz", "login", "csrf", "options", "submit", "turn", "verify"].map((id) => `${id}=passed`));
    expect(result).toMatchObject({ sessionId: "session-probe", taskId: "task-00000001" });
    expect(seen).toEqual([`task-workspace-v1|${csrf}|amc_session=s1|stub|none`]);
  });

  it.each([
    ["advancing ledger", "verified", 2],
    ["kept moving", "failed", 3],
    ["different session", "failed", 1],
    ["different revision", "failed", 1],
    ["first revision changed", "failed", 1],
    ["other failure", "failed", 1],
    ["signature and advancement", "failed", 1],
    ["refresh unavailable", "failed", 1]
  ] as const)("refreshes only the same closed turn after a stale verification (%s)", async (mode, status, count) => {
    const seen: string[] = [], revisions: number[] = [];
    const submitted = newTask();
    const routes = governedServer("externally-anchored", seen, submitted);
    const path = "/api/v1/native-tasks/task-00000001";
    const stale = "Recorded history changed during verification. Refresh and explicitly verify the current snapshot; the earlier verdict is not current.";
    const error = mode === "signature and advancement" ? "Bad signature. " + stale : mode === "other failure" ? "Bad signature." : stale;
    const closed = () => ({ ...submitted, revision: mode === "first revision changed" ? 2 : 1, state: "closed", verification: "failed", error });
    const poll = routes[path]!;
    routes[path] = (req, body) => {
      if (!revisions.length) return poll(req, body);
      if (mode === "refresh unavailable") return { status: 503 };
      const task = { ...closed(), sessionId: mode === "different session" ? "elsewhere" : submitted.sessionId,
        revision: mode === "different revision" ? 4 : closed().revision };
      return { status: 200, body: { ok: true, data: { task } } };
    };
    routes[path + "/verify"] = (_req, body) => {
      revisions.push(body.expectedRevision);
      const data = revisions.length > 1 && mode !== "kept moving" ? { ...closed(), error: null, verification: "externally-anchored", verificationScope: scope } : closed();
      return { status: 200, body: { ok: true, data } };
    };
    const result = await governedTurnProbe({ baseUrl: await stub(routes), username: "u", password: "p", timeoutMs: 5_000, pollMs: 5 });
    expect(result.status).toBe(status);
    expect(seen).toHaveLength(1);
    expect(revisions).toEqual([1, 1, 1].slice(0, count));
    if (count > 1) expect(result.verificationAttempts).toBe(count);
  });

  it.each([
    { clientRequestId: "earlier-client" }, { lastClientRequestId: "next-client" }, { revision: 2 }, { agentId: "other-agent" },
    { provider: "other" }, { tools: "all" }, { maxSteps: 2 }, { maxTokens: 512 }
  ])("refuses an unrelated 202 even if the rest of the server agrees with it %j", async change => {
    const task = newTask(), routes = governedServer("externally-anchored", [], task);
    const path = "/api/v1/native-tasks", start = routes[path]!;
    routes[path] = (req, body) => {
      const reply = start(req, body);
      Object.assign(task, change);
      return { status: reply.status, body: { ok: true, data: task } };
    };
    const result = await governedTurnProbe({ baseUrl: await stub(routes), username: "u", password: "p", timeoutMs: 5000 });
    expect(result.status).toBe("failed");
    expect(result.failedStep).toBe("submit");
    expect(result.verificationAttempts).toBe(0);
  });

  it("does not submit against a different agent", async () => {
    const seen: string[] = [];
    const baseUrl = await stub(governedServer("externally-anchored", seen));
    const result = await governedTurnProbe({ baseUrl, username: "u", password: "p", agentId: "requested", timeoutMs: 5000 });
    expect(result.failedStep).toBe("options");
    expect(seen).toHaveLength(0);
  });

  it.each([
    { clientRequestId: "earlier-client" }, { lastClientRequestId: "next-client" }, { agentId: "another-agent" },
    { provider: "other" }, { tools: "all" }, { maxSteps: 2 }, { maxTokens: 512 },
    { taskId: "other" }, { sessionId: "other" }, { revision: 2 }, { state: "released" },
    { verificationScope: null }, { verificationScope: { scope: "complete-ledger", unfinalizedSessions: ["gw-1"] } },
    { verification: "anchored-prefix", verificationScope: { scope: "verified-prefix", unfinalizedSessions: [] } },
    { verification: "anchored-prefix", verificationScope: { scope: "verified-prefix", unfinalizedSessions: ["session-probe"] } }
  ])("refuses a changed task or inconsistent verification scope on the first response %j", async change => {
    const path = "/api/v1/native-tasks/task-00000001/verify";
    const routes = governedServer("externally-anchored"), verify = routes[path]!;
    routes[path] = (req, body) => {
      const reply = verify(req, body);
      Object.assign((reply.body as { data: object }).data, change);
      return reply;
    };
    const result = await governedTurnProbe({ baseUrl: await stub(routes), username: "u", password: "p", timeoutMs: 5000 });
    expect(result.status).toBe("failed");
    expect(result.failedStep).toBe("verify");
  });

  it("cannot pass a verification returned after the deadline", async () => {
    const baseUrl = await stub(governedServer("externally-anchored"));
    let offset = 0;
    const now = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + offset);
    try {
      const fetchImpl: typeof fetch = async (url, init) => {
        const reply = await fetch(url, init);
        if (String(url).includes("/verify?")) offset = 6_000;
        return reply;
      };
      const result = await governedTurnProbe({ baseUrl, username: "u", password: "p", fetchImpl, timeoutMs: 5000 });
      expect(result.status).toBe("failed");
      expect(result.failedStep).toBe("verify");
    } finally { clock.mockRestore(); }
  });

  it("reports an anchored verified prefix as its own status, never as verified, and records what it covers", async () => {
    const complete = await governedTurnProbe({ baseUrl: await stub(governedServer("externally-anchored")), username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 });
    expect(complete).toMatchObject({ status: "verified", verification: "externally-anchored", verificationScope: { scope: "complete-ledger" } });
    const prefix = await governedTurnProbe({ baseUrl: await stub(governedServer("anchored-prefix")), username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 });
    expect(prefix).toMatchObject({ status: "verified-prefix", failedStep: null, verification: "anchored-prefix",
      verificationScope: { scope: "verified-prefix", unfinalizedSessions: ["gw-1"] } });
    expect(prefix.steps.at(-1)).toMatchObject({ id: "verify", status: "passed", verification: "anchored-prefix" });
    // A prefix scope attached to any other verdict does not pass.
    for (const verdict of ["not-verified", "failed"]) {
      expect((await governedTurnProbe({ baseUrl: await stub(governedServer(verdict)), username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 })).status).toBe("failed");
    }
  });

  it("waits up to readyTimeoutMs for a container that is still starting (connection refused, then 503)", async () => {
    let healthz = 0;
    const starting: Record<string, Handler> = { ...governedServer("externally-anchored"),
      "/healthz": () => (++healthz < 3 ? { status: 503, body: { status: "starting" } } : ok()) };
    const base = await stub(starting);
    let refused = 2;
    const fetchImpl = (url: string, init: RequestInit) => (refused-- > 0 ? Promise.reject(new TypeError("fetch failed")) : fetch(url, init));
    const waited = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", fetchImpl, readyTimeoutMs: 5_000, timeoutMs: 5_000, pollMs: 10 });
    expect(waited.status).toBe("verified");

    // Without a ready window (readyTimeoutMs 0, the CLI default) the first refusal still fails at healthz.
    refused = 1;
    const once = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", fetchImpl, timeoutMs: 5_000, pollMs: 10 });
    expect(once.failedStep).toBe("healthz");
  });

  it("claims a one-time pairing code before login when Studio's LAN mode requires pairing", async () => {
    const paired: Record<string, Handler> = { ...governedServer("externally-anchored"),
      "/pair/claim": (_req, body) => (body?.code === "1234567890"
        ? { status: 200, body: { ok: true }, headers: { "set-cookie": "amc_pairing=p1; HttpOnly" } } : { status: 400, body: { error: "pairing failed" } }),
      "/auth/login": (req) => (String(req.headers.cookie).includes("amc_pairing=p1")
        ? { status: 200, body: { ok: true }, headers: { "set-cookie": "amc_session=s1; HttpOnly" } } : { status: 403, body: { error: "pairing required before login" } }) };
    const base = await stub(paired);
    const probe = (pairingCode?: string | (() => Promise<string>)) =>
      governedTurnProbe({ baseUrl: base, username: "u", password: "p", pairingCode, timeoutMs: 5_000, pollMs: 10 });
    expect((await probe()).failedStep).toBe("login");
    expect((await probe("0000000000")).failedStep).toBe("pair");
    const minted = await probe(async () => "1234567890");
    expect(minted.status).toBe("verified");
    expect(minted.steps.slice(0, 4).map((s: { id: string }) => s.id)).toEqual(["healthz", "readyz", "pair", "login"]);

    // The Helm test runs the chart's copy from a ConfigMap volume: a symlink into a ..data directory.
    const dir = mkdtempSync(join(tmpdir(), "amc-probe-cm-")); dirs.push(dir);
    mkdirSync(join(dir, "..data"));
    writeFileSync(join(dir, "..data", "governed-turn-probe.mjs"), read("deploy/helm/amc/files/governed-turn-probe.mjs"));
    symlinkSync("..data/governed-turn-probe.mjs", join(dir, "governed-turn-probe.mjs"));
    for (const [name, value] of [["user", "u\n"], ["pass", "p\n"], ["code", "1234567890\n"]]) writeFileSync(join(dir, name), value);
    const cli = await promisify(execFile)(process.execPath, [join(dir, "governed-turn-probe.mjs"), "--base-url", base, "--username-file", join(dir, "user"),
      "--password-file", join(dir, "pass"), "--pairing-code-file", join(dir, "code"), "--timeout-ms", "5000"], { cwd: dir });
    expect(JSON.parse(cli.stdout).status).toBe("verified");
  });

  it("requires only the operator role and never submits a task with an owner session", async () => {
    for (const roles of [["OWNER"], ["OPERATOR", "OWNER"], ["VIEWER"], []]) {
      const seen: string[] = [];
      const base = await stub({ ...governedServer("externally-anchored", seen),
        "/auth/me": () => ({ status: 200, body: { nativeCsrfToken: csrf, roles } }) });
      const result = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", timeoutMs: 5000, pollMs: 10 });
      expect(result.status).toBe("failed");
      expect(seen).toEqual([]);
    }
  });

  it("fails when Studio's verification verdict is not a verified scope", async () => {
    // "workspace-key-consistency" is unanchored: since P0-51 an unpinned key never verifies.
    for (const verdict of ["failed", "not-verified", "workspace-key-consistency"]) {
      const base = await stub(governedServer(verdict));
      const result = await governedTurnProbe({ baseUrl: base, username: "u", password: "p", timeoutMs: 5_000, pollMs: 10 });
      expect(result.status).toBe("failed");
      expect(result.failedStep).toBe("verify");
    }
  });

  it("the Helm test pod ships a byte-identical copy and the compose verify profile mounts the script and is admitted", () => {
    expect(read("deploy/helm/amc/files/governed-turn-probe.mjs")).toBe(read("scripts/deploy/governed-turn-probe.mjs"));
    const hook = read("deploy/helm/amc/templates/tests/governed-turn.yaml");
    expect(hook).not.toMatch(/owner(?:Username|Password)Secret|amc_owner_/);
    expect(hook).toContain("amc_probe_password");
    expect(hook.match(/helm\.sh\/hook: test/g)).toHaveLength(2);
    expect(hook).toContain('.Files.Get "files/governed-turn-probe.mjs"');
    expect(hook).toContain('command: ["node", "/probe/governed-turn-probe.mjs"]');
    // LAN mode (the chart default) needs a one-time pairing code: an optional Secret the operator creates before `helm test`.
    expect(hook).toMatch(/- --pairing-code-file\n\s+- \/run\/secrets\/amc_pairing_code\n/);
    expect(hook).toMatch(/name: \{\{ include "amc\.fullname" \. \}\}-test-pairing\n\s+optional: true\n\s+items:\n\s+- key: code\n\s+path: amc_pairing_code\n/);
    expect(read("deploy/helm/amc/templates/networkpolicy.yaml")).toContain("app.kubernetes.io/component: governed-turn-test");
    const compose = read("docker/docker-compose.yml");
    expect(compose).toMatch(/amc-verify:\n\s+profiles: \["verify"\]/);
    const profile = compose.split("  amc-verify:")[1]!.split("\nvolumes:")[0]!;
    expect(profile).not.toContain("amc_owner_");
    expect(profile).toContain("amc_probe_password");
    expect(compose).toContain("../scripts/deploy/governed-turn-probe.mjs:/probe/governed-turn-probe.mjs:ro");
    // Studio admits native requests only from hosts in AMC_CORS_ALLOWED_ORIGINS plus the bind host.
    const verifyBaseUrl = /amc-verify:[\s\S]*?- --base-url\n\s+- (\S+)\n/.exec(compose)?.[1];
    expect(verifyBaseUrl).toBe("http://amc-studio:3212");
    const studioEnv = /amc-studio:\n[\s\S]*?environment:\n((?:\s+(?:- |# ).*\n)+)/.exec(compose)?.[1] ?? "";
    const origins = /- AMC_CORS_ALLOWED_ORIGINS=(\S+)\n/.exec(studioEnv)?.[1]?.split(",") ?? [];
    expect(origins).toContain(verifyBaseUrl);
  });
});
