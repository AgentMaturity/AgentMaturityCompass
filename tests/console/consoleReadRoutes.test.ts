import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { resolveApiRolePolicy } from "../../src/api/accessPolicy.js";
import { handleConsoleReadRoute } from "../../src/api/consoleReadRouter.js";
import { addUser } from "../../src/auth/authApi.js";
import { planCanary } from "../../src/lifecycle/canaryPlan.js";
import { installNativeUpdatePolicy, requestNativeUpdateApproval } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { manifestDigest } from "../../src/lifecycle/versionManifest.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { makeFixture, type EsignFixture } from "../esign/esignHarness.js";
import { AUDITOR, cleanupGovernanceFixtures, decideBound, governanceFixture, loginAs, OWNER } from "../governor/governanceFixture.js";
import { manifest } from "../lifecycle/lifecycleFixture.js";
import { setMode } from "../../src/mode/mode.js";
import { APPROVER_PASSWORD, createRequest, installPolicy, scriptedIo } from "../esign/esignHarness.js";
import { makeEsignature } from "../../src/esign/esignSign.js";
import { approvalDecisionRecord } from "../../src/esign/esignRecord.js";
import { writeLesson } from "../helpers/reasoningMemoryFixture.js";
import { operatorTrustHome, workspaceKeyPem } from "../helpers/trustContext.js";
import { buildValidationPackage } from "../../src/audit/validationPackage.js";
import { receiptPath, writeReceipt } from "../../src/evolve/evolveReceipt.js";
import { readFileSync } from "node:fs";
import { openLedger } from "../../src/ledger/ledger.js";

// The esign policy install asks for a person at a terminal; this suite stands in for one.
vi.mock("../../src/vault/operatorContext.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/vault/operatorContext.js")>(), interactiveOperator: () => ({ ok: true })
}));

/**
 * The HP-47 console read routes (src/api/consoleReadRouter.ts, consoleReadRoutes2.ts): methods, malformed addresses,
 * bounded lists, no host paths in an answer, the canary actor by name, and who may read what through Studio.
 */
interface Answer { status: number; headers: Record<string, string>; text: string; body: { ok: boolean; data?: any; error?: string } }

async function call(ws: string, url: string, method = "GET"): Promise<Answer> {
  const req = Readable.from([]) as unknown as IncomingMessage;
  Object.assign(req, { method, url });
  let status = 200; let text = ""; const headers: Record<string, string> = {};
  const res = {
    writeHead: (code: number, more?: Record<string, string>) => { status = code; Object.assign(headers, more ?? {}); return res; },
    setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; return res; },
    end: (chunk?: string | Buffer) => { text += chunk === undefined ? "" : chunk.toString(); }
  } as unknown as ServerResponse;
  expect(await handleConsoleReadRoute(url.split("?")[0]!, method, req, res, ws)).toBe(true);
  return { status, headers, text, body: text.startsWith("{") ? JSON.parse(text) : { ok: false } };
}

const ROUTES = ["/waiting", "/evolve/runs", "/evolve/runs/x", "/harness/agents/default", "/harness/diff", "/rewind/sessions/x", "/esign", "/memory/held",
  "/validation/packages", "/validation/packages/evidence-a.json", "/monitoring/agents/default", "/monitoring/agents/default/post-market"]
  .map((path) => `/api/v1/console${path}`);

let fx: EsignFixture | null = null;
afterEach(() => { fx?.cleanup(); fx = null; cleanupGovernanceFixtures(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("console read routes in process", () => {
  test("every route refuses a method other than GET with 405 and names no other route", async () => {
    fx = makeFixture();
    for (const url of ROUTES) for (const method of ["POST", "PUT", "DELETE"]) {
      const answer = await call(fx.workspace, url, method);
      expect([url, method, answer.status, answer.body.error]).toEqual([url, method, 405, "These console routes only read."]);
    }
    const req = Readable.from([]) as unknown as IncomingMessage;
    expect(await handleConsoleReadRoute("/api/v1/consolex", "GET", req, {} as ServerResponse, fx.workspace)).toBe(false);
  });

  test("a malformed %-escape in any route is a 400, not a server error", async () => {
    fx = makeFixture();
    for (const url of ["/api/v1/console/evolve/runs/%zz", "/api/v1/console/harness/agents/%E0%A4%A", "/api/v1/console/rewind/sessions/%zz",
      "/api/v1/console/validation/packages/%zz", "/api/v1/console/monitoring/agents/%zz"]) {
      const answer = await call(fx.workspace, url);
      expect([url, answer.status, answer.body.error]).toEqual([url, 400, "The address has a malformed %-escape."]);
    }
  });

  test("an empty workspace answers each list with nothing to show, no-store, and no host path", async () => {
    fx = makeFixture();
    const runs = await call(fx.workspace, "/api/v1/console/evolve/runs");
    expect(runs.status).toBe(200);
    expect(runs.headers["cache-control"]).toBe("no-store");
    expect(runs.body.data).toMatchObject({ runs: [], total: 0, proposals: [] });
    expect((await call(fx.workspace, "/api/v1/console/validation/packages")).body.data).toEqual({ packages: [], total: 0, folder: "the workspace folder" });
    expect((await call(fx.workspace, "/api/v1/console/memory/held")).body.data).toEqual({ agentId: "default", total: 0, held: [] });
    expect((await call(fx.workspace, "/api/v1/console/monitoring/agents/default")).body.data).toMatchObject({ agentId: "default", canary: { value: null }, shadow: null, drift: { value: null } });
    expect((await call(fx.workspace, "/api/v1/console/evolve/runs/nope")).body.error).toBe("No evolve loop nope in this workspace.");
    for (const url of ROUTES.filter((route) => !route.includes("/diff") && !route.includes("/rewind/"))) {
      expect(JSON.stringify((await call(fx.workspace, url)).body)).not.toContain(fx.root);
    }
  });

  test("bad agent ids, refs, turns and windows are refused with 400 in plain words", async () => {
    fx = makeFixture();
    const ws = fx.workspace;
    expect((await call(ws, "/api/v1/console/memory/held?agentId=../x")).status).toBe(400);
    expect((await call(ws, "/api/v1/console/harness/agents/..%2Fx")).body).toMatchObject({ ok: false, error: "not an agent id" });
    expect((await call(ws, "/api/v1/console/harness/diff?agentId=default&a=x&b=y")).body.error).toBe("a and b are each a session id or a 64-character harness digest");
    expect((await call(ws, "/api/v1/console/rewind/sessions/not a session?toTurn=0")).body.error).toBe("not a session id");
    expect((await call(ws, "/api/v1/console/esign?agentId=Bad!")).body.error).toBe("not an agent id");
    expect((await call(ws, "/api/v1/console/evolve/runs/Bad_Loop")).body.error).toBe("a loop id is 1-48 characters of a-z, 0-9 and -");
    expect((await call(ws, "/api/v1/console/validation/packages/evidence-a.json?part=other")).status).toBe(404);
    const window = await call(ws, "/api/v1/console/monitoring/agents/default/post-market?since=2020-01-01&until=2026-01-01");
    expect([window.status, window.body.error]).toEqual([400, "since and until are dates (YYYY-MM-DD) or epoch milliseconds, since before until, at most 366 days apart"]);
  });

  test("the package list is bounded: the newest 50 by name, with the total", async () => {
    fx = makeFixture();
    for (let at = 0; at < 52; at += 1) writeFileSync(join(fx.workspace, `evidence-x-${String(at).padStart(2, "0")}.json`), "{}");
    const list = (await call(fx.workspace, "/api/v1/console/validation/packages")).body.data as { packages: { name: string; verified: boolean; reason: string }[]; total: number };
    expect(list.total).toBe(52);
    expect(list.packages).toHaveLength(50);
    expect(list.packages[0]).toEqual({ name: "evidence-x-02.json", verified: false, reason: "Package is not a readable evidence package." });
    const refused = await call(fx.workspace, "/api/v1/console/validation/packages/evidence-x-02.json");
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("The package");
  });
});

describe("records in the workspace", () => {
  test("evolve loops without a receipt, with an unreadable one, and an evolve folder that is not a folder", async () => {
    fx = makeFixture();
    const ws = fx.workspace;
    mkdirSync(join(ws, ".amc", "evolve", "loop-none"), { recursive: true });
    mkdirSync(join(ws, ".amc", "evolve", "loop-bad"), { recursive: true });
    writeFileSync(join(ws, ".amc", "evolve", "loop-bad", "receipt.json"), "not json");
    mkdirSync(join(ws, ".amc", "evolve", "Not_A_Loop"), { recursive: true });
    const list = (await call(ws, "/api/v1/console/evolve/runs")).body.data;
    expect(list.total).toBe(2);
    expect(list.runs).toEqual(expect.arrayContaining([{ loopId: "loop-none", state: "absent", receipt: "none" }, { loopId: "loop-bad", state: "absent", receipt: "unreadable" }]));
    expect((await call(ws, "/api/v1/console/evolve/runs/loop-none")).body.error).toBe("No evolve loop loop-none in this workspace.");
    // A journal that was started (a run cut short) and one that was sealed, with no receipt yet.
    mkdirSync(join(ws, ".amc", "evolve", "loop-sealed"), { recursive: true });
    const ledger = openLedger(ws);
    try {
      ledger.startSession({ sessionId: "evolve-loop-none", runtime: "unknown", binaryPath: "console-test", binarySha256: "f".repeat(64) });
      ledger.startSession({ sessionId: "evolve-loop-sealed", runtime: "unknown", binaryPath: "console-test", binarySha256: "f".repeat(64) });
      ledger.sealSession("evolve-loop-sealed");
    } finally { ledger.close(); }
    const states = (await call(ws, "/api/v1/console/evolve/runs")).body.data.runs.map((run: { loopId: string; state: string }) => [run.loopId, run.state]);
    expect(states).toEqual(expect.arrayContaining([["loop-none", "open"], ["loop-sealed", "sealed"]]));
    expect((await call(ws, "/api/v1/console/evolve/runs/loop-none")).body.data).toEqual({ loopId: "loop-none", state: "open", receipt: null });
    const bad = await call(ws, "/api/v1/console/evolve/runs/loop-bad");
    expect([bad.status, bad.body.error]).toEqual([409, "The receipt of loop loop-bad could not be read or checked. See why with: amc evolve show loop-bad"]);
    const other = makeFixture();
    try {
      writeFileSync(join(other.workspace, ".amc", "evolve"), "a file");
      expect((await call(other.workspace, "/api/v1/console/evolve/runs")).status).toBe(409);
    } finally { other.cleanup(); }
  });

  test("evolve: a signed receipt is listed with its numbers; its detail names every problem; an edited one does not verify", async () => {
    fx = makeFixture();
    const ws = fx.workspace;
    const numbers = { families: 6, discordant: 6, wins: 6, losses: 0, ties: 0, pValue: 1 / 64, alpha: 0.05, baselinePassRate: 0, candidatePassRate: 1, passRateDelta: 1, requiredLosses: 0 };
    const body = (loopId: string, createdAt: number) => ({ schema: "amc.evolve-receipt/v1" as const, loopId, createdAt, amcVersion: "x", isolation: "same-user" as const, unpinnedInputs: ["clock"],
      note: "n", verdict: "IMPROVED" as const, reason: "sign test", numbers, baseline: { personaDigest: "b", preset: null },
      candidate: { id: "g1c1", personaDigest: "c", persona: "Keep <b>it</b>.", patchDigest: "p", editorSessionId: null },
      corpus: { suiteId: "s", suitePin: "x", partitionDigest: "x", digests: { train: [], select: [], test: [] }, promptDigests: { train: [], select: [], test: [] }, testFamilies: [] },
      testClaim: null, safety: { suitePin: "s", baselineRun: null, candidateRun: null, candidatePassed: true },
      route: { providerId: "stub", model: "amc-stub-1", baseUrl: "http://secret.invalid", credential: null, maxTokens: 1024 },
      attemptSettings: { attempts: 1, maxSteps: 2, generations: 1, population: 1, agentId: "evolve-eval" }, testRuns: null, variants: [],
      journal: { sessionId: `evolve-${loopId}`, lastStageEventHash: null } });
    writeReceipt(ws, body("made", 1) as never);
    writeReceipt(ws, body("later", 2) as never);
    writeFileSync(receiptPath(ws, "later"), readFileSync(receiptPath(ws, "later"), "utf8").replace("IMPROVED", "NOT_IMPROVED"));
    const list = (await call(ws, "/api/v1/console/evolve/runs")).body.data;
    expect(list.runs.map((run: { loopId: string; receipt: string }) => [run.loopId, run.receipt])).toEqual([["later", "signature-does-not-verify"], ["made", "signed"]]);
    expect(list.runs[1]).toMatchObject({ verdict: "IMPROVED", agentId: "evolve-eval", providerId: "stub", model: "amc-stub-1", numbers: { wins: 6 } });
    const detail = (await call(ws, "/api/v1/console/evolve/runs/made")).body.data;
    expect(detail).toMatchObject({ loopId: "made", state: "sealed", receipt: { verdict: "IMPROVED", route: { providerId: "stub", model: "amc-stub-1", maxTokens: 1024 } } });
    expect(detail.receipt.route).not.toHaveProperty("baseUrl");
    expect(detail.problems).toContain("the loop's journal is not sealed");
    expect(detail.problems).toContain("the candidate persona does not match its digest");
  });

  test("signatures: a policy that covers a request nobody decided yet, for the workspace and for one agent", async () => {
    fx = makeFixture();
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const request = createRequest(fx);
    const report = (await call(fx.workspace, "/api/v1/console/esign")).body.data;
    expect(report).toMatchObject({ status: "verified", policy: "verified", total: 1, orphans: [] });
    expect(report.records[0]).toMatchObject({ record: { kind: "approval-decision", id: request.approvalRequestId }, signatures: [], missing: [], status: "complete" });
    expect((await call(fx.workspace, "/api/v1/console/esign?agentId=default")).body.data.total).toBe(1);
    // A signature no decision embeds is an orphan: listed without its stored ledger row.
    await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval", record: approvalDecisionRecord(request, "APPROVE_EXECUTE", "Reviewed"),
      request, requirement: request.esignRequirement ?? null, selector: null, io: scriptedIo([APPROVER_PASSWORD]) });
    const orphans = (await call(fx.workspace, "/api/v1/console/esign")).body.data.orphans;
    expect(orphans).toHaveLength(1);
    expect(orphans[0].manifestation).toContain("approver");
    expect(orphans[0].ledger).not.toHaveProperty("row");
  });

  test("rewind: a turn that is not a number, a session that does not exist, and agent mode", async () => {
    fx = makeFixture();
    const ws = fx.workspace, id = "00000000-0000-4000-8000-000000000000";
    expect((await call(ws, `/api/v1/console/rewind/sessions/${id}?toTurn=one`)).body.error).toBe("toTurn takes a turn number: 0, 1, 2 and so on");
    const missing = await call(ws, `/api/v1/console/rewind/sessions/${id}?toTurn=0`);
    expect([missing.status, missing.body.error]).toEqual([404, `No native session ${id} in this workspace.`]);
    setMode(ws, "agent");
    const refused = await call(ws, `/api/v1/console/rewind/sessions/${id}?toTurn=0`);
    expect([refused.status, refused.body.error]).toEqual([403, "This workspace is in agent mode, so a rewind plan is not shown."]);
  });

  test("held memory lists a held item redacted, harness answers for the default agent, and the post-market report is built unsigned", async () => {
    fx = makeFixture();
    const ws = fx.workspace;
    const item = writeLesson(ws, "console-route", "A lesson <b>with markup</b>");
    const held = (await call(ws, "/api/v1/console/memory/held")).body.data;
    expect(held).toMatchObject({ agentId: "default", total: 1, held: [{ memoryId: item.memoryId, status: "pending", item: { summary: "A lesson <b>with markup</b>" } }] });
    expect(JSON.stringify(held)).not.toContain(fx.root);
    writeFileSync(join(ws, ".amc", "memory", "reasoning", "items", "mem_4444444444444444.json"), "not json");
    const unreadable = (await call(ws, "/api/v1/console/memory/held")).body.data.held.find((row: { item: unknown }) => row.item === null);
    expect(unreadable).toMatchObject({ item: null });
    expect((await call(ws, "/api/v1/console/harness/diff?agentId=Bad!&a=x&b=y")).body.error).toBe("agentId is 1 to 128 characters of a-z, 0-9, _ and -, starting with a letter or digit");
    const req = Readable.from([]) as unknown as IncomingMessage;
    Object.assign(req, { method: "GET", url: "/api/v1/console/unknown" });
    expect(await handleConsoleReadRoute("/api/v1/console/unknown", "GET", req, {} as ServerResponse, ws)).toBe(false);
    // A request object without a url (no query) reads as no parameters at all.
    const bare = async (pathname: string) => {
      let status = 200; let text = "";
      const res = { writeHead: (code: number) => { status = code; return res; }, setHeader: () => res, end: (chunk?: string) => { text += chunk ?? ""; } } as unknown as ServerResponse;
      await handleConsoleReadRoute(pathname, "GET", Readable.from([]) as unknown as IncomingMessage, res, ws);
      return { status, error: (JSON.parse(text) as { error?: string }).error };
    };
    expect(await bare("/api/v1/console/esign")).toEqual({ status: 200, error: undefined });
    expect(await bare("/api/v1/console/rewind/sessions/00000000-0000-4000-8000-000000000000")).toEqual({ status: 400, error: "toTurn takes a turn number: 0, 1, 2 and so on" });
    expect(await bare("/api/v1/console/harness/diff")).toEqual({ status: 400, error: "a and b are each a session id or a 64-character harness digest" });
    const harness = await call(ws, "/api/v1/console/harness/agents/default");
    expect(harness.status).toBe(200);
    expect(harness.body.data).toMatchObject({ agentId: "default", record: { agentId: "default" } });
    expect(JSON.stringify(harness.body)).not.toContain(fx.root);
    const diff = await call(ws, `/api/v1/console/harness/diff?agentId=default&a=${"a".repeat(64)}&b=${"b".repeat(64)}`);
    expect(diff.status).toBe(404);
    const report = await call(ws, "/api/v1/console/monitoring/agents/default/post-market?since=2026-01-01&until=2026-02-01");
    expect(report.status).toBe(200);
    expect(report.body.data.signed).toBe(false);
    expect(report.body.data.report.sessions.records).toEqual({ rows: [], total: 0 });
    expect((await call(ws, "/api/v1/console/monitoring/agents/default/post-market")).status).toBe(200);
  });
});

describe("validation package downloads", () => {
  test("a package the operator's pins verify is listed with its states and offered with its binder; others are refused", async () => {
    fx = makeFixture();
    const ws = fx.workspace;
    const built = await buildValidationPackage({ workspace: ws, agentId: "default", since: 0, now: Date.now(), type: "annex-iv" });
    const name = basename(built.packagePath);
    const unpinned = (await call(ws, "/api/v1/console/validation/packages")).body.data.packages[0];
    expect(unpinned).toEqual({ name, verified: false, reason: "The signer was not admitted. Use a public key pinned independently of the package." });
    const home = operatorTrustHome([{ publicKeyPem: workspaceKeyPem(ws, "auditor"), purposes: ["artifact-seal", "revocation-list", "config-signature"] },
      { publicKeyPem: workspaceKeyPem(ws, "monitor"), purposes: ["ledger-row"] }]);
    vi.stubEnv("AMC_HOME", home);
    try {
      const listed = (await call(ws, "/api/v1/console/validation/packages")).body.data.packages[0];
      expect(listed).toMatchObject({ name, verified: true, binder: true, binderChecked: true, type: "annex-iv", agentId: "default" });
      expect(Object.values(listed.states as Record<string, number>).reduce((sum, count) => sum + count, 0)).toBe(listed.controls);
      const pkg = await call(ws, `/api/v1/console/validation/packages/${name}`);
      expect([pkg.status, pkg.headers["Content-Disposition"], pkg.headers["Content-Type"]]).toEqual([200, `attachment; filename="${name}"`, "application/json"]);
      expect(pkg.body).toMatchObject({ body: { type: "annex-iv", agentId: "default" } });
      const binder = await call(ws, `/api/v1/console/validation/packages/${name}?part=binder`);
      expect([binder.status, binder.headers["Content-Type"], binder.headers["Content-Disposition"]]).toEqual([200, "text/html; charset=utf-8", `attachment; filename="${name.replace(/\.json$/, ".html")}"`]);
      expect(binder.text).toContain("<html");
      expect((await call(ws, `/api/v1/console/validation/packages/${name}?part=other`)).body.error).toBe("part is package or binder");
      copyFileSync(built.packagePath, join(ws, "evidence-copy.json"));
      expect((await call(ws, "/api/v1/console/validation/packages/evidence-copy.json?part=binder")).body.error).toBe("This package has no printable binder beside it.");
      writeFileSync(join(ws, "evidence-edited.json"), JSON.stringify({ ...pkg.body, body: { ...(pkg.body as unknown as { body: object }).body, agentId: "other" } }));
      const edited = await call(ws, "/api/v1/console/validation/packages/evidence-edited.json");
      expect(edited.status).toBe(409);
      expect(edited.body.error).toMatch(/^The package does not verify, so it is not offered: /);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("the canary actor", () => {
  test("monitoring names the owner who planned the canary by username, not by user id", async () => {
    for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
    const { workspace } = governanceFixture();
    const { tokenFile, userId } = loginAs(workspace, "canary-owner", ["OWNER"]);
    await installNativeUpdatePolicy({ workspace, sessionTokenFile: tokenFile, bytes: Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", channel: "stable",
      versionPin: null, approvalRequired: true, windows: null, autoRollbackOn: [], enforcement: "notify" })) });
    const candidate = manifest({ compositionDigest: "candidate-composition" });
    decideBound(workspace, await requestNativeUpdateApproval({ workspace, sessionTokenFile: tokenFile, manifest: candidate }), [OWNER, AUDITOR]);
    planCanary({ workspace, agentId: "default", sessionTokenFile: tokenFile, candidateVersionDigest: manifestDigest(candidate), baselineVersionDigest: manifestDigest(manifest()),
      percent: 10, startAt: Date.now() - 60_000, durationMs: 3_600_000, stopConditions: [], shadow: { enabled: true, maxRuns: 2, maxTokens: 100 } });
    const state = (await call(workspace, "/api/v1/console/monitoring/agents/default")).body.data;
    expect(state.canary.value.change.actor).toBe(userId);
    expect(state.canary.value.actorName).toBe("canary-owner");
    expect(state.shadow).toEqual({ value: expect.objectContaining({ runs: 0 }) });
  });
});

describe("console read routes through Studio", () => {
  function get(port: number, path: string, cookie?: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { connection: "close", ...(cookie ? { cookie } : {}) } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
      req.on("error", reject);
      req.end();
    });
  }
  function login(port: number, username: string, password: string): Promise<string> {
    const body = JSON.stringify({ username, password });
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/auth/login", method: "POST", headers: { connection: "close", "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
        res.resume();
        res.on("end", () => resolve(String(([] as string[]).concat(res.headers["set-cookie"] ?? [])[0]).split(";")[0]!));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  test("signed out is 401 everywhere; a viewer reads lists but not a rewind plan or a package download", async () => {
    fx = makeFixture();
    addUser({ workspace: fx.workspace, username: "viewer", roles: ["VIEWER"], password: "console-viewer-password-1" });
    const server = await startStudioApiServer({ workspace: fx.workspace, host: "127.0.0.1", port: 0, token: "admin-token-for-test" });
    const port = (server as unknown as { port: number }).port;
    try {
      for (const url of ROUTES) expect([url, await get(port, url)]).toEqual([url, 401]);
      const viewer = await login(port, "viewer", "console-viewer-password-1");
      expect(await get(port, "/api/v1/console/evolve/runs", viewer)).toBe(200);
      expect(await get(port, "/api/v1/console/memory/held", viewer)).toBe(200);
      expect(await get(port, "/api/v1/console/rewind/sessions/x?toTurn=0", viewer)).toBe(403);
      expect(await get(port, "/api/v1/console/validation/packages/evidence-a.json", viewer)).toBe(403);
    } finally {
      await server.close();
    }
  });

  test("the role policy: reads for every person, rewind plans for verifiers, package downloads for attesters", () => {
    expect(resolveApiRolePolicy("/api/v1/console/esign", "GET").roles).toContain("VIEWER");
    expect(resolveApiRolePolicy("/api/v1/console/rewind/sessions/x", "GET").roles).not.toContain("VIEWER");
    expect(resolveApiRolePolicy("/api/v1/console/validation/packages/evidence-a.json", "GET").roles).toEqual(expect.not.arrayContaining(["VIEWER", "APPROVER"]));
    expect(resolveApiRolePolicy("/api/v1/console/validation/packages", "GET").roles).toContain("VIEWER");
  });
});
