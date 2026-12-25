import { createServer, request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { issueLeaseForCli, revokeLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { createHostUser, createWorkspaceRecord, initHostDb, setWorkspaceStatus } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";

// A request to one workspace that carries a lease naming another workspace is refused with one answer. A row lands in
// the requested workspace's signed ledger only when the lease verifies under the workspace it names. A lease that its own
// workspace signed and refuses is a row in that workspace.

const tempRoots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

async function pickFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") throw new Error("failed to allocate port");
  return address.port;
}

async function postIntent(port: number, workspaceId: string, lease: string, cookie?: string): Promise<{ status: number; body: string }> {
  const raw = JSON.stringify({ agentId: "default", toolName: "git.status", requestedMode: "SIMULATE", args: {} });
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      `http://127.0.0.1:${port}/w/${workspaceId}/api/toolhub/intent`,
      {
        method: "POST",
        headers: {
          connection: "close",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(raw),
          ...(cookie ? { cookie } : {}),
          "x-amc-lease": lease
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.on("error", rejectPromise);
    req.write(raw);
    req.end();
  });
}

function setupHost(): { hostDir: string; workspaceA: string; workspaceB: string } {
  process.env.AMC_VAULT_PASSPHRASE = "lease-mismatch-audit-passphrase";
  const hostDir = mkdtempSync(join(tmpdir(), "amc-lease-mismatch-audit-"));
  tempRoots.push(hostDir);
  initHostDb(hostDir);
  createHostUser({ hostDir, username: "admin", password: "admin-pass-123", isHostAdmin: true });
  createWorkspaceRecord({ hostDir, workspaceId: "ws-a", name: "Workspace A" });
  createWorkspaceRecord({ hostDir, workspaceId: "ws-b", name: "Workspace B" });
  const workspaceA = hostWorkspaceDir(hostDir, "ws-a");
  const workspaceB = hostWorkspaceDir(hostDir, "ws-b");
  initWorkspace({ workspacePath: workspaceA, trustBoundaryMode: "isolated" });
  initWorkspace({ workspacePath: workspaceB, trustBoundaryMode: "isolated" });
  return { hostDir, workspaceA, workspaceB };
}

async function withRouter<T>(hostDir: string, run: (port: number) => Promise<T>): Promise<T> {
  const port = await pickFreePort();
  const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port, defaultWorkspaceId: "ws-a" });
  try {
    return await run(port);
  } finally {
    await host.close();
  }
}

function ledgerCounts(workspace: string): { sessions: number; events: number } {
  const ledger = openLedger(workspace);
  try {
    return { sessions: ledger.getAllSessions().length, events: ledger.getAllEvents().length };
  } finally {
    ledger.close();
  }
}

function issueLeaseOfA(workspaceA: string): string {
  return issueLeaseForCli({
    workspace: workspaceA,
    workspaceId: "ws-a",
    agentId: "default",
    ttl: "30m",
    scopes: "gateway:llm,toolhub:intent,toolhub:execute",
    routes: "/openai",
    models: "gpt-*",
    rpm: 60,
    tpm: 200000
  }).token;
}

/** A token of the right shape whose payload names a workspace and whose second part is random bytes. */
function unsignedClaim(workspaceId: string): string {
  const payload = Buffer.from(JSON.stringify({ workspaceId, agentId: "default" }), "utf8").toString("base64url");
  return `${payload}.${randomBytes(64).toString("base64url")}`;
}

/** A real lease whose payload was edited after signing; the original signature part is kept. */
function editedPayload(lease: string): string {
  const [payloadPart, signaturePart] = lease.split(".");
  const payload = JSON.parse(Buffer.from(payloadPart!, "base64url").toString("utf8")) as Record<string, unknown>;
  const edited = Buffer.from(JSON.stringify({ ...payload, agentId: "intruder" }), "utf8").toString("base64url");
  return `${edited}.${signaturePart}`;
}

describe("host router lease workspace mismatch", () => {
  test("a hosted reporting lease can close its own report but cannot grant other access", async () => {
    const { hostDir, workspaceA } = setupHost();
    const report = issueLeaseForCli({ workspace: workspaceA, workspaceId: "ws-a", agentId: "default", ttl: "10m",
      scopes: "bridge:report", routes: "/bridge", models: "*", rpm: 30, tpm: 10000 }).token;
    const inference = issueLeaseForCli({ workspace: workspaceA, workspaceId: "ws-a", agentId: "default", ttl: "10m",
      scopes: "gateway:inference", routes: "/openai/v1/chat/completions", models: "gpt-fixture", rpm: 30, tpm: 10000 }).token;
    await withRouter(hostDir, async port => {
      const call = async (path: string, token: string, body: object | undefined = undefined, workspaceId = "ws-a") => {
        const response = await fetch(`http://127.0.0.1:${port}/w/${workspaceId}${path}`, {
          method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body), redirect: "manual"
        });
        return { status: response.status, body: await response.json() };
      };
      const sample = { session_id: "app-notice", event_type: "reviewed", payload: { items: 2 }, complete: true };
      const chat = { model: "gpt-fixture", messages: [{ role: "user", content: "Fictional note." }] };
      const modelPath = "/bridge/openai/v1/chat/completions";
      expect(await call("/bridge/evidence", report, sample)).toMatchObject({ status: 200, body: { received: true, sessionId: "app-notice" } });
      expect(await call("/bridge/telemetry", report, { sessionId: "app-finish", eventType: "agent_process_exited", payload: "done" }))
        .toMatchObject({ status: 200, body: { ok: true, sessionId: "app-finish" } });
      const ledger = openLedger(workspaceA, { readonly: true });
      try {
        expect(ledger.getSessionById("app-notice")?.ended_ts).toEqual(expect.any(Number));
        expect(ledger.getSessionById("app-finish")?.ended_ts).toEqual(expect.any(Number));
        const recorded = ledger.getAllEvents().filter(event => event.session_id === "app-notice");
        expect(recorded).toHaveLength(1);
        expect(JSON.parse(recorded[0]!.meta_json)).toMatchObject({ source: "bridge-report", trustTier: "SELF_REPORTED" });
      } finally { ledger.close(); }
      expect((await call("/bridge/evidence", report, sample, "ws-b")).status).toBe(403);
      expect((await call("/bridge/evidence", inference, sample)).status).toBe(403);
      expect((await call(modelPath, report, chat)).status).toBe(403);
      for (const token of [report, inference]) {
        expect((await call("/api/status", token)).status).toBe(401);
        expect((await call("/bridge/evidence", token)).status).toBe(401);
      }
      expect((await call("/bridge/openai/v1/responses", inference, chat)).status).toBe(403);
      expect((await call(modelPath, inference, { ...chat, model: "other" })).status).toBe(403);
      const audioPath = "/bridge/openai/v1/audio/speech";
      const audioGrant = issueLeaseForCli({ workspace: workspaceA, workspaceId: "ws-a", agentId: "default", ttl: "10m",
        scopes: "gateway:inference", routes: audioPath.slice("/bridge".length), models: "gpt-fixture", rpm: 30, tpm: 10000 }).token;
      const audio = { model: "gpt-fixture", input: "Read a title", voice: "fixture" };
      expect((await call(audioPath, audioGrant, audio, "ws-b")).status).toBe(403);
      expect((await call(audioPath, audioGrant, { ...audio, model: "other" })).status).toBe(403);
      expect((await call(modelPath, audioGrant, chat)).status).toBe(403);
      expect((await call("/api/status", audioGrant)).status).toBe(401);
      expect(await call(audioPath, audioGrant, audio)).toMatchObject({ status: 403, body: { error: "NON_CHAT_OPERATION_NOT_APPROVED" } });
      const { loadPromptPolicy } = await import("../src/prompt/promptPolicyStore.js");
      const { promptPolicyApplyForApi } = await import("../src/prompt/promptPackApi.js");
      const policy = loadPromptPolicy(workspaceA);
      policy.promptPolicy.enforcement.allowedNonChatOperations = ["audio"];
      await promptPolicyApplyForApi({ workspace: workspaceA, policy, actor: "test-owner", reason: "Review fixture speech." });
      expect((await call(audioPath + "?option=1", audioGrant, audio)).status).toBe(403);
      expect(await call(audioPath, audioGrant, audio)).toEqual({ status: 503, body: { error: "gateway unavailable" } });

      // A real host with no running model gateway must refuse after matching the model.
      expect(await call(modelPath, inference, chat)).toEqual({ status: 503, body: { error: "gateway unavailable" } });
    });
  }, 45_000);

  test("an unsigned-claim token naming another workspace is refused and writes no ledger row", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const beforeA = ledgerCounts(workspaceA);
    const beforeB = ledgerCounts(workspaceB);
    const denied = await withRouter(hostDir, (port) => postIntent(port, "ws-b", unsignedClaim("ws-a")));
    expect(denied.status).toBe(403);
    expect(denied.body).toContain("lease workspace mismatch");
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
    expect(ledgerCounts(workspaceA)).toEqual(beforeA);
  }, 40_000);

  test("an edited-payload lease of another workspace is refused and writes no ledger row", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const token = editedPayload(issueLeaseOfA(workspaceA));
    const beforeA = ledgerCounts(workspaceA);
    const beforeB = ledgerCounts(workspaceB);
    const denied = await withRouter(hostDir, (port) => postIntent(port, "ws-b", token));
    expect(denied.status).toBe(403);
    expect(denied.body).toContain("lease workspace mismatch");
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
    expect(ledgerCounts(workspaceA)).toEqual(beforeA);
  }, 40_000);

  test("a cached issuer loses authority immediately after suspension", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const token = issueLeaseOfA(workspaceA);
    const before = ledgerCounts(workspaceB);
    await withRouter(hostDir, async port => {
      const first = await postIntent(port, "ws-b", token);
      const after = ledgerCounts(workspaceB);
      expect(after).not.toEqual(before);
      setWorkspaceStatus(hostDir, "ws-a", "SUSPENDED");
      expect(await postIntent(port, "ws-b", token)).toEqual(first);
      expect(ledgerCounts(workspaceB)).toEqual(after);
    });
  }, 60_000);

  test("a stale session presented with a lease cannot provision a requested workspace", async () => {
    const { hostDir, workspaceA } = setupHost();
    const token = issueLeaseOfA(workspaceA);
    await withRouter(hostDir, async port => {
      createWorkspaceRecord({ hostDir, workspaceId: "ws-new", name: "Unused" });
      const target = hostWorkspaceDir(hostDir, "ws-new");
      expect(existsSync(target)).toBe(false);
      const response = await postIntent(port, "ws-new", token, "amc_session=expired");
      expect(response.status).toBe(403);
      expect(existsSync(target)).toBe(false);
    });
  }, 60_000);

  test("a lease claim cannot initialize a workspace known only to the host directory", async () => {
    const { hostDir, workspaceB } = setupHost();
    const before = ledgerCounts(workspaceB);
    await withRouter(hostDir, async port => {
      createWorkspaceRecord({ hostDir, workspaceId: "ws-new", name: "Unused" });
      const target = hostWorkspaceDir(hostDir, "ws-new");
      expect(existsSync(target)).toBe(false);
      expect((await postIntent(port, "ws-b", unsignedClaim("ws-new"))).status).toBe(403);
      expect(existsSync(target)).toBe(false);
      expect(ledgerCounts(workspaceB)).toEqual(before);
    });
  }, 60_000);

  test("a token naming a workspace with no host record is refused and writes no ledger row", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const beforeA = ledgerCounts(workspaceA);
    const beforeB = ledgerCounts(workspaceB);
    const denied = await withRouter(hostDir, (port) => postIntent(port, "ws-b", unsignedClaim("made-up-workspace")));
    expect(denied.status).toBe(403);
    expect(denied.body).toContain("lease workspace mismatch");
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
    expect(ledgerCounts(workspaceA)).toEqual(beforeA);
  }, 40_000);

  test("repeated unverified mismatches write no rows and log at a bounded rate without the token", async () => {
    const { hostDir, workspaceB } = setupHost();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const beforeB = ledgerCounts(workspaceB);
    const tokens = Array.from({ length: 25 }, () => unsignedClaim("ws-a"));
    const answers = await withRouter(hostDir, async (port) => {
      const out: Array<{ status: number; body: string }> = [];
      for (const token of tokens) out.push(await postIntent(port, "ws-b", token));
      return out;
    });
    expect(answers.every((answer) => answer.status === 403)).toBe(true);
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
    const lines = errorSpy.mock.calls.map((call) => call.map(String).join(" "));
    const naming = lines.filter((line) => line.includes("ws-b"));
    expect(naming.length).toBeGreaterThanOrEqual(1);
    expect(naming.length).toBeLessThanOrEqual(10);
    for (const token of tokens) {
      expect(lines.some((line) => line.includes(token) || line.includes(token.split(".")[1]!))).toBe(false);
    }
  }, 60_000);

  test("a revoked lease leaves a row in the workspace that signed it, wherever it is used", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const lease = issueLeaseOfA(workspaceA);
    const { leaseId } = JSON.parse(Buffer.from(lease.split(".")[0]!, "base64url").toString("utf8")) as { leaseId: string };
    revokeLeaseForCli({ workspace: workspaceA, leaseId, reason: "revoked-fixture", token: lease });
    const beforeA = ledgerCounts(workspaceA);
    const beforeB = ledgerCounts(workspaceB);
    const [elsewhere, home] = await withRouter(hostDir, async (port) => [await postIntent(port, "ws-b", lease), await postIntent(port, "ws-a", lease)]);
    expect(elsewhere!.status).toBe(403);
    expect(elsewhere!.body).toContain("lease workspace mismatch");
    expect(home).toEqual({ status: 401, body: expect.stringContaining("lease revoked") });
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
    expect(ledgerCounts(workspaceA)).toEqual({ sessions: beforeA.sessions + 2, events: beforeA.events + 2 });
    const ledger = openLedger(workspaceA, { readonly: true });
    try {
      expect(ledger.getAllEvents().slice(-2).map((event) => JSON.parse(event.meta_json) as Record<string, unknown>)).toMatchObject(
        ["ws-b", "ws-a"].map((asked) => ({ auditType: "LEASE_REFUSED", agentId: "default", leaseId, reason: "lease revoked", path: `/w/${asked}/api/toolhub/intent` })));
    } finally { ledger.close(); }
  }, 40_000);

  test("a genuine lease of another workspace is audited once in the requested workspace with the same answer", async () => {
    const { hostDir, workspaceA, workspaceB } = setupHost();
    const lease = issueLeaseOfA(workspaceA);
    const beforeB = ledgerCounts(workspaceB);
    const { genuine, sessions, events } = await withRouter(hostDir, async (port) => {
      const genuineAnswer = await postIntent(port, "ws-b", lease);
      const ledgerB = openLedger(workspaceB);
      try {
        return { genuine: genuineAnswer, sessions: ledgerB.getAllSessions(), events: ledgerB.getAllEvents() };
      } finally {
        ledgerB.close();
      }
    });
    expect(genuine.status).toBe(403);
    expect(genuine.body).toContain("lease workspace mismatch");
    expect(sessions.length).toBe(beforeB.sessions + 1);
    expect(events.length).toBe(beforeB.events + 1);
    const meta = JSON.parse(events[events.length - 1]!.meta_json) as Record<string, unknown>;
    expect(meta).toMatchObject({
      auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
      severity: "HIGH",
      leaseWorkspaceId: "ws-a",
      requestedWorkspaceId: "ws-b",
      trustTier: "OBSERVED"
    });
  }, 40_000);

  test("an unverified mismatch gets the same status and body as a genuine one", async () => {
    const { hostDir, workspaceA } = setupHost();
    const lease = issueLeaseOfA(workspaceA);
    const [genuine, unsigned] = await withRouter(hostDir, async (port) => [
      await postIntent(port, "ws-b", lease),
      await postIntent(port, "ws-b", unsignedClaim("ws-a"))
    ]);
    expect(genuine!.status).toBe(403);
    expect(unsigned).toEqual(genuine);
  }, 40_000);

  test("an unsigned-claim token naming the requested workspace gets the verifier's refusal and writes no row", async () => {
    const { hostDir, workspaceB } = setupHost();
    const beforeB = ledgerCounts(workspaceB);
    const denied = await withRouter(hostDir, (port) => postIntent(port, "ws-b", unsignedClaim("ws-b")));
    expect(denied.status).toBe(401);
    expect(denied.body).not.toContain("lease workspace mismatch");
    expect(ledgerCounts(workspaceB)).toEqual(beforeB);
  }, 40_000);

  test("a token nobody signed gets one answer, whether or not the workspace it names exists", async () => {
    const { hostDir, workspaceA } = setupHost();
    const [payload, signature] = editedPayload(issueLeaseOfA(workspaceA)).split(".");
    const lease = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<string, unknown>;
    const edited = (workspaceId: string) => `${Buffer.from(JSON.stringify({ ...lease, workspaceId }), "utf8").toString("base64url")}.${signature}`;
    await withRouter(hostDir, async (port) => {
      for (const token of [edited, unsignedClaim, () => "invalid.invalid", () => "not-a-lease"]) {
        const [there, absent] = [await postIntent(port, "ws-b", token("ws-b")), await postIntent(port, "made-up-workspace", token("made-up-workspace"))];
        expect(there.status).toBe(401);
        expect(absent).toEqual(there);
      }
      expect((await postIntent(port, "ws-b", edited("ws-b"))).body).toContain("signature verification failed");
    });
  }, 60_000);
});
