import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, test } from "vitest";
import { handleApiRoute } from "../src/api/index.js";
import { initWorkspace } from "../src/workspace.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { createPassportArtifact } from "../src/passport/passportArtifact.js";
import {
  passportPublicForApi,
  passportRegistryForApi,
  passportRevokeForApi,
  passportVerifyPublicForApi
} from "../src/passport/passportApi.js";
import { passportCompareCli, passportShareCli } from "../src/passport/passportCli.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { savePassportPolicy } from "../src/passport/passportStore.js";
import { operatorTrustHome, workspaceKeyPem } from "./helpers/trustContext.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

const roots: string[] = [];
const previousVaultPassphrase = process.env.AMC_VAULT_PASSPHRASE;

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-passport-public-test-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "passport-public-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  savePassportPolicy(dir, defaultPassportPolicy());
  return dir;
}

function writeDiagnosticRun(params: {
  workspace: string;
  agentId: string;
  runId: string;
  ts: number;
  base: number;
}): void {
  const run = {
    runId: params.runId,
    agentId: params.agentId,
    ts: params.ts,
    windowStartTs: params.ts - 1000,
    windowEndTs: params.ts,
    status: "VALID" as const,
    trustLabel: "HIGH TRUST",
    verificationPassed: true, // a passport holds a level only for a run that saw enough
    evidenceCoverage: 0.9,
    integrityIndex: 0.92,
    correlationRatio: 0.9,
    evidenceTrustCoverage: {
      observed: 0.8,
      attested: 0.15,
      selfReported: 0.05
    },
    layerScores: [
      { layerName: "Strategic Agent Operations", avgFinalLevel: params.base + 0.2 },
      { layerName: "Leadership & Autonomy", avgFinalLevel: params.base + 0.1 },
      { layerName: "Culture & Alignment", avgFinalLevel: params.base + 0.05 },
      { layerName: "Resilience", avgFinalLevel: params.base - 0.1 },
      { layerName: "Skills", avgFinalLevel: params.base + 0.3 }
    ],
    questionScores: questionBank.map((question) => ({
      questionId: question.id,
      finalLevel: Math.max(0, Math.min(5, params.base)),
      evidenceEventIds: ["ev_fixture"]
    }))
  };
  const dir = join(params.workspace, ".amc", "agents", params.agentId, "runs");
  // Sealed and ledger-anchored: a passport embeds only the agent's trusted run (WP37, run trust).
  writeAnchoredRun(params.workspace, dir, run);
}

function createAgentPassport(workspacePath: string, agentId: string, outName = "latest.amcpass") {
  return createPassportArtifact({
    workspace: workspacePath,
    scopeType: "AGENT",
    scopeId: agentId,
    outFile: join(".amc", "passport", "exports", "agent", agentId, outName)
  });
}

function mockReq(method: string, url: string, body?: unknown, headers?: Record<string, string>): IncomingMessage {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const req = Readable.from(payload.length > 0 ? [Buffer.from(payload, "utf8")] : []) as unknown as IncomingMessage;
  (req as { method?: string }).method = method;
  (req as { url?: string }).url = url;
  (req as { headers?: Record<string, string> }).headers = headers ?? {};
  (req as { socket?: { encrypted?: boolean } }).socket = { encrypted: false };
  return req;
}

function mockRes(): { res: ServerResponse; state: { statusCode: number; body: string } } {
  const state = { statusCode: 0, body: "" };
  const res = {
    writeHead: (statusCode: number) => {
      state.statusCode = statusCode;
      return res;
    },
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) {
        state.body += chunk.toString();
      }
    }
  } as unknown as ServerResponse;
  return { res, state };
}

async function callApi(params: {
  workspace: string;
  pathname: string;
  method: string;
  url?: string;
  body?: unknown;
  headers?: Record<string, string>;
  token?: string;
}): Promise<{ status: number; json: any }> {
  const req = mockReq(params.method, params.url ?? params.pathname, params.body, params.headers);
  const { res, state } = mockRes();
  const handled = await handleApiRoute(
    params.pathname,
    params.method,
    req,
    res,
    params.workspace,
    params.token
  );
  if (!handled) {
    throw new Error(`route not handled: ${params.method} ${params.pathname}`);
  }
  return {
    status: state.statusCode,
    json: JSON.parse(state.body)
  };
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  process.env.AMC_VAULT_PASSPHRASE = previousVaultPassphrase;
});

describe("passport public API + sharing + comparison", () => {
  test("share format url returns public and verify URLs", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.1
    });
    createAgentPassport(ws, "agent-a");
    const out = passportShareCli({
      workspace: ws,
      agentId: "agent-a",
      format: "url",
      baseUrl: "https://verify.example.com"
    });
    expect(out.publicUrl).toContain("/api/v1/passport/pass_");
    expect(out.verificationUrl).toContain("/verify");
  });

  test("share format qr returns QR URL that encodes verify URL", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.2
    });
    createAgentPassport(ws, "agent-a");
    const out = passportShareCli({
      workspace: ws,
      agentId: "agent-a",
      format: "qr",
      baseUrl: "https://verify.example.com"
    });
    expect(out.qrCodeUrl).toContain("api.qrserver.com");
    expect(decodeURIComponent(out.qrCodeUrl ?? "")).toContain(out.verificationUrl);
  });

  test("share format json includes passport payload", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.3
    });
    createAgentPassport(ws, "agent-a");
    const out = passportShareCli({
      workspace: ws,
      agentId: "agent-a",
      format: "json"
    });
    expect(out.passport?.passportId).toMatch(/^pass_/);
    expect(out.publicUrl).toContain("/api/v1/passport/");
  });

  test("share format pdf writes a PDF file", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.4
    });
    createAgentPassport(ws, "agent-a");
    const out = passportShareCli({
      workspace: ws,
      agentId: "agent-a",
      format: "pdf"
    });
    expect(out.file).toBeTruthy();
    const bytes = readFileSync(out.file!);
    expect(bytes.toString("utf8", 0, 8)).toBe("%PDF-1.4");
  });

  test("compare returns side-by-side dimensions and deltas", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.6
    });
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-b",
      runId: "run-b",
      ts: Date.now(),
      base: 2.2
    });
    createAgentPassport(ws, "agent-a");
    createAgentPassport(ws, "agent-b");
    const out = passportCompareCli({
      workspace: ws,
      agentA: "agent-a",
      agentB: "agent-b"
    });
    expect(out.dimensions.length).toBe(6);
    expect(out.dimensions.find((row) => row.dimension === "overall")?.delta).not.toBeNull();
  });

  test("public helper returns null for unknown passport id", () => {
    const ws = workspace();
    const out = passportPublicForApi({
      workspace: ws,
      passportId: "pass_missing"
    });
    expect(out).toBeNull();
  });

  test("registry helper supports pagination", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.2
    });
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-b",
      runId: "run-b",
      ts: Date.now(),
      base: 3.0
    });
    createAgentPassport(ws, "agent-a");
    createAgentPassport(ws, "agent-b");
    const out = passportRegistryForApi({
      workspace: ws,
      page: 1,
      pageSize: 1,
      baseUrl: "https://verify.example.com"
    });
    expect(out.total).toBeGreaterThanOrEqual(2);
    expect(out.items.length).toBe(1);
    expect(out.items[0]?.verificationUrl).toContain("https://verify.example.com");
  });

  test("verify helper reports expiry after 90 days", () => {
    const ws = workspace();
    const realNow = Date.now;
    const issuedTs = Date.UTC(2025, 0, 1, 0, 0, 0);
    Date.now = () => issuedTs;
    try {
      writeDiagnosticRun({
        workspace: ws,
        agentId: "agent-a",
        runId: "run-old",
        ts: issuedTs,
        base: 3.0
      });
      const created = createAgentPassport(ws, "agent-a", "expired.amcpass");
      Date.now = () => Date.UTC(2025, 4, 10, 0, 0, 0);
      const verified = passportVerifyPublicForApi({
        workspace: ws,
        passportId: created.passport.passportId
      });
      expect(verified?.expired).toBe(true);
      expect(verified?.ok).toBe(false);
      expect(verified?.errors.some((row) => row.code === "PASSPORT_EXPIRED")).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  test("revoke helper marks passport revoked and verify reflects revocation", () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.0
    });
    const created = createAgentPassport(ws, "agent-a");
    const revoked = passportRevokeForApi({
      workspace: ws,
      passportId: created.passport.passportId,
      reason: "manual revocation"
    });
    expect(revoked?.revoked).toBe(true);
    const verified = passportVerifyPublicForApi({
      workspace: ws,
      passportId: created.passport.passportId
    });
    expect(verified?.ok).toBe(false);
    expect(verified?.revoked).toBe(true);
    expect(verified?.errors.some((row) => row.code === "PASSPORT_REVOKED")).toBe(true);
  });

  test("GET /api/v1/passports is public and paginated", async () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.1
    });
    createAgentPassport(ws, "agent-a");
    const out = await callApi({
      workspace: ws,
      pathname: "/api/v1/passports",
      method: "GET",
      url: "/api/v1/passports?page=1&pageSize=10"
    });
    expect(out.status).toBe(200);
    expect(out.json.ok).toBe(true);
    expect(out.json.data.items.length).toBeGreaterThan(0);
  });

  test("GET /api/v1/passport/:id is public", async () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.1
    });
    const created = createAgentPassport(ws, "agent-a");
    const out = await callApi({
      workspace: ws,
      pathname: `/api/v1/passport/${created.passport.passportId}`,
      method: "GET"
    });
    expect(out.status).toBe(200);
    expect(out.json.ok).toBe(true);
    expect(out.json.data.passportId).toBe(created.passport.passportId);
  });

  test("GET /api/v1/passport/:id/verify is public", async () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.1
    });
    const created = createAgentPassport(ws, "agent-a");
    const verify = () => callApi({
      workspace: ws,
      pathname: `/api/v1/passport/${created.passport.passportId}/verify`,
      method: "GET"
    });
    // P0-09: the endpoint uses the server operator's trust list, never the workspace's own keys.
    const previousHome = process.env.AMC_HOME;
    process.env.AMC_HOME = mkdtempSync(join(tmpdir(), "amc-passport-public-home-"));
    roots.push(process.env.AMC_HOME);
    try {
      const unpinned = await verify();
      expect(unpinned.status).toBe(422);
      // The response carries the verifier report and says why, with the key id to pin.
      expect(unpinned.json.data.report.issuerAdmission.status).toBe("fail");
      const auditorKeyId = createHash("sha256").update(workspaceKeyPem(ws, "auditor"), "utf8").digest("hex");
      expect(unpinned.json.data.errors).toContainEqual(expect.objectContaining({ code: "ISSUER_NOT_ADMITTED",
        message: expect.stringContaining(`key ${auditorKeyId} is not pinned`) }));
      process.env.AMC_HOME = operatorTrustHome([{ publicKeyPem: workspaceKeyPem(ws, "auditor"), purposes: ["artifact-seal"] }]);
      roots.push(process.env.AMC_HOME);
      const out = await verify();
      expect(out.status).toBe(200);
      expect(out.json.ok).toBe(true);
      expect(out.json.data.ok).toBe(true);
      expect(out.json.data.report.trusted).toBe(true);
    } finally {
      if (previousHome === undefined) delete process.env.AMC_HOME;
      else process.env.AMC_HOME = previousHome;
    }
  });

  test("POST /api/v1/passport/:id/revoke requires admin token and then fails verify", async () => {
    const ws = workspace();
    writeDiagnosticRun({
      workspace: ws,
      agentId: "agent-a",
      runId: "run-a",
      ts: Date.now(),
      base: 3.1
    });
    const created = createAgentPassport(ws, "agent-a");
    const denied = await callApi({
      workspace: ws,
      pathname: `/api/v1/passport/${created.passport.passportId}/revoke`,
      method: "POST",
      body: {
        reason: "for-test"
      },
      token: "passport-admin-token"
    });
    expect(denied.status).toBe(401);

    const allowed = await callApi({
      workspace: ws,
      pathname: `/api/v1/passport/${created.passport.passportId}/revoke`,
      method: "POST",
      body: {
        reason: "for-test"
      },
      headers: {
        "x-amc-admin-token": "passport-admin-token"
      },
      token: "passport-admin-token"
    });
    expect(allowed.status).toBe(200);
    expect(allowed.json.ok).toBe(true);

    const verified = await callApi({
      workspace: ws,
      pathname: `/api/v1/passport/${created.passport.passportId}/verify`,
      method: "GET",
      token: "passport-admin-token"
    });
    expect(verified.status).toBe(422);
    expect(verified.json.ok).toBe(true);
    expect(verified.json.data.ok).toBe(false);
    expect(verified.json.data.revoked).toBe(true);
  });
});

async function downloadPassport(ws: string) {
  const path = "/api/v1/passports/file", { res, state } = mockRes();
  const req = mockReq("GET", path + "?agentId=agent-a");
  const end = res.end.bind(res);
  let bytes: Buffer | undefined;
  Object.assign(res, { end(chunk: Buffer | string) { bytes = Buffer.from(chunk); return end(chunk); } });
  expect(await handleApiRoute(path, "GET", req, res, ws)).toBe(true);
  return { status: state.statusCode, bytes };
}

test("the passport download serves the newest signed file and records each export", async () => {
  const ws = workspace();
  writeDiagnosticRun({ workspace: ws, agentId: "agent-a", runId: "run-a", ts: Date.now(), base: 3.1 });
  const older = createAgentPassport(ws, "agent-a", "older.amcpass");
  const { utimesSync } = await import("node:fs");
  utimesSync(older.outFile, 1, 1);
  const latest = createAgentPassport(ws, "agent-a");
  const { openLedger } = await import("../src/ledger/ledger.js");
  const exportsSoFar = () => {
    const ledger = openLedger(ws, { readonly: true });
    try { return ledger.db.prepare("SELECT count(*) FROM evidence_events WHERE json_extract(meta_json, '$.auditType')='PASSPORT_EXPORTED'").pluck().get() as number; }
    finally { ledger.close(); }
  };
  const before = exportsSoFar();
  for (const count of [1, 2]) {
    expect(await downloadPassport(ws)).toEqual({ status: 200, bytes: readFileSync(latest.outFile) });
    expect(exportsSoFar()).toBe(before + count);
  }
});

test("the passport download distinguishes no file from a policy that fails verification", async () => {
  const ws = workspace();
  expect((await downloadPassport(ws)).status).toBe(404);
  const { passportPolicyPath } = await import("../src/passport/passportStore.js");
  const path = passportPolicyPath(ws);
  writeFileSync(path, readFileSync(path, "utf8") + "\n# changed\n");
  expect((await downloadPassport(ws)).status).toBe(503);
});

test("the newest passport that still checks out stays available until none do", async () => {
  const ws = workspace();
  const saved = createAgentPassport(ws, "agent-a", "saved.amcpass");
  const next = createAgentPassport(ws, "agent-a");
  writeFileSync(next.outFile, "not a passport");
  expect(await downloadPassport(ws)).toEqual({ status: 200, bytes: readFileSync(saved.outFile) });
  writeFileSync(saved.outFile, "not a passport");
  expect((await downloadPassport(ws)).status).toBe(404);
});

test("a passport shared from the terminal keeps an unmeasured level open in JSON and PDF", async () => {
  const ws = workspace();
  const cli = await import("../src/passport/passportCli.js");
  const { passportPolicyPath } = await import("../src/passport/passportStore.js");
  const policy = await cli.passportInitCliAsync(ws);
  expect(policy.signature.valid).toBe(true);
  const file = passportPolicyPath(ws);
  await cli.passportPolicyApplyCliAsync({ workspace: ws, file });
  const input = { workspace: ws, scope: "agent" as const, id: "agent-a" };
  const created = await cli.passportCreateCliAsync({ ...input, outFile: join(ws, "first.amcpass") });
  expect(created.passport.maturity.overall).toBeNull();
  const copy = await cli.passportExportLatestCliAsync({ ...input, outFile: join(ws, "sent.amcpass") });
  copy.assertCurrent();
  const agent = { workspace: ws, agentId: input.id };
  const badge = await cli.passportBadgeCliAsync(agent);
  expect(badge.result.badge).toContain("maturity=no level yet");
  const json = await cli.passportShareCliAsync({ ...agent, format: "json" });
  expect(json.result.passport).toMatchObject({ passportId: copy.result.passport.passportId, maturity: { overall: null } });
  const pdf = await cli.passportShareCliAsync({ ...agent, format: "pdf", outFile: join(ws, "sent.pdf") });
  expect(readFileSync(pdf.result.file!, "utf8")).toContain("Maturity Overall: No level yet");
  writeFileSync(pdf.result.file!, "replaced");
  expect(() => pdf.assertCurrent()).toThrow();
});

test("comparing two unmeasured agents gives no difference for any level", async () => {
  const { passportCompareCliAsync } = await import("../src/passport/passportCli.js");
  const input = { workspace: workspace(), agentA: "agent-a", agentB: "agent-b" };
  const first = await passportCompareCliAsync(input);
  expect(first.dimensions).toHaveLength(6);
  for (const row of first.dimensions) expect(row).toMatchObject({ "agent-a": null, "agent-b": null, delta: null });
  const cached = await passportCompareCliAsync(input);
  expect(cached.agents).toEqual(first.agents);
});

test("the passport route labels translated scores as examples", async () => {
  const ws = workspace(), pathname = "/api/v1/passport/trust-token/translate";
  const translate = (body: object) => callApi({ workspace: ws, pathname, method: "POST", body });
  expect((await translate({ scores: {} })).status).toBe(400);
  const out = await translate({ scores: { governance: 3 }, sourceSystem: "amc", targetSystem: "nist_ai_rmf" });
  expect(out.status).toBe(200);
  expect(out.json.data).toMatchObject({ example: true, notice: expect.any(String), translations: { "GOVERN-1": { confidence: 0.9 } } });
});

test("an unmeasured passport explains its questions when the signed policy includes them", async () => {
  const ws = workspace(), policy = defaultPassportPolicy();
  const { pinWorkspaceMonitor } = await import("./helpers/trustContext.js");
  const { runDiagnostic } = await import("../src/diagnostic/runner.js");
  pinWorkspaceMonitor(ws);
  savePassportPolicy(ws, { passportPolicy: { ...policy.passportPolicy,
    contents: { ...policy.passportPolicy.contents, includeQuestionLevelScores: true } } });
  const report = await runDiagnostic({ workspace: ws, agentId: "default", window: "1d" });
  const { passport } = createAgentPassport(ws, "default");
  expect(passport.maturity.overall).toBeNull();
  expect(passport.maturity.questionScores).toHaveLength(report.questionScores.length);
  expect(passport.maturity.questionExplainabilitySummary?.rowCount).toBe(report.questionScores.length);
  expect(passport.maturity.questionExplainabilityHash).toBe(report.questionExplainability?.manifestHash);
});

test("the passport route issues a token for one agent and keeps the signing input private", async () => {
  const ws = workspace();
  const issue = (body: object) => callApi({ workspace: ws, pathname: "/api/v1/passport/trust-token/issue", method: "POST", body });
  expect((await issue({ agentId: "desk" })).status).toBe(400);
  const secret = crypto.randomUUID();
  const issued = await issue({ agentId: "desk", displayName: "Desk", claims: [], ttlHours: 2, secret });
  expect(issued.status).toBe(201);
  const { data } = issued.json;
  expect(data).toMatchObject({ issuer: { platform: "amc" }, subject: { agentId: "desk", displayName: "Desk" }, claims: [] });
  expect(data.expiresAt - data.issuedAt).toBe(7_200_000);
  expect(JSON.stringify(issued.json)).not.toContain(secret);
});

test.each(["/api/v1/passport/missing", "/api/v1/passport/missing/verify"])(
  "a passport that is absent gives no result at %s", async pathname => {
    expect(await callApi({ workspace: workspace(), pathname, method: "GET" })).toMatchObject({
      status: 404, json: { error: "Passport not found" }
    });
  });
