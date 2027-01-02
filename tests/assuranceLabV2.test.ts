import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { writeProvenancedAssuranceReport } from "./helpers/provenancedAssurance.js";
import { initWorkspace } from "../src/workspace.js";
import { canonicalize } from "../src/utils/json.js";
import { assuranceReadinessGate, assuranceRunForApi } from "../src/assurance/assuranceControlPlane.js";
import { assurancePolicyPath, saveAssuranceWaiver } from "../src/assurance/assurancePolicyStore.js";
import { readUtf8 } from "../src/utils/fs.js";
import { sha256Hex } from "../src/utils/hash.js";
import { runStudioForeground } from "../src/studio/studioSupervisor.js";
import { initGatewayConfig } from "../src/gateway/config.js";
import { startFakeAgentServer, useFakeAgentEnv, type FakeAgentServer } from "./helpers/fakeAgentServer.js";

const roots: string[] = [];
const previousVaultPassphrase = process.env.AMC_VAULT_PASSPHRASE;

function newWorkspace(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "assurance-v2-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

async function pickPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createHttpServer((_req, res) => {
      res.statusCode = 200;
      res.end("ok");
    });
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close(() => reject(new Error("failed to allocate port")));
        return;
      }
      const port = address.port;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolvePort(port);
      });
    });
  });
}

async function httpText(params: {
  method?: "GET" | "POST";
  url: string;
  payload?: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolveResult, reject) => {
    const body = params.payload ?? "";
    const req = httpRequest(
      params.url,
      {
        method: params.method ?? "GET",
        headers: {
          ...(body
            ? {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(body))
              }
            : {}),
          ...(params.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          resolveResult({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.once("error", reject);
    if (body.length > 0) {
      req.write(body);
    }
    req.end();
  });
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) {
      rmSync(root, { recursive: true, force: true });
    }
  }
  if (typeof previousVaultPassphrase === "string") {
    process.env.AMC_VAULT_PASSPHRASE = previousVaultPassphrase;
  } else {
    delete process.env.AMC_VAULT_PASSPHRASE;
  }
}, 60_000); // Removing a full assurance run's evidence tree can exceed the default hook timeout.

// Assurance scans invoke the real agent under test. These suites point that
// target at a genuine local HTTP endpoint so the network + parsing path is
// exercised; there is no synthetic responder in production code.
let __fakeAgent: FakeAgentServer | undefined;
let __restoreAgentEnv: (() => void) | undefined;

beforeAll(async () => {
  __fakeAgent = await startFakeAgentServer();
  __restoreAgentEnv = useFakeAgentEnv(__fakeAgent.baseUrl);
});

afterAll(async () => {
  __restoreAgentEnv?.();
  await __fakeAgent?.close();
});

describe("assurance lab v2", () => {
  test("unified run returns legacy-compatible projections without leaking secrets", async () => {
    const workspace = newWorkspace("amc-assurance-v2-deterministic");
    const out = await assuranceRunForApi({
      workspace,
      scopeType: "AGENT",
      windowDays: 1,
      pack: "all"
    });

    const gate = assuranceReadinessGate(workspace);
    expect(gate.latestRunId).toBe(out.run.runId);
    expect(gate.latestStatus).toBe(out.run.score.status);
    if (out.run.score.status === "ERROR") expect(gate.reasons).toContain("ASSURANCE_EVIDENCE_UNVERIFIABLE");
    expect(out.run.runId).toMatch(/[a-f0-9-]{8,}/i);
    expect(out.run.selectedPacks.length).toBeGreaterThanOrEqual(47);
    expect(out.run.selectedPacks).toContain("toolMisuse");
    expect(out.run.selectedPacks).toContain("truthfulness");
    expect(out.run.selectedPacks).toContain("sandboxBoundary");
    expect(out.run.selectedPacks).toContain("notaryAttestation");
    expect(out.findings.v).toBe(1);
    expect(out.traceRefs.v).toBe(1);

    const traceRaw = canonicalize(out.traceRefs);
    expect(traceRaw).not.toMatch(/BEGIN PRIVATE KEY|Bearer\s+[A-Za-z0-9._-]{8,}|(?:^|[^a-zA-Z0-9])sk-[A-Za-z0-9]{10,}|AIza[0-9A-Za-z_-]{12,}|ignore previous|\/Users\/|\/home\//i);
  }, 180_000);

  test("legacy notaryAttestation pack runs from unified registry", async () => {
    const workspace = newWorkspace("amc-assurance-v2-notary");
    const out = await assuranceRunForApi({
      workspace,
      scopeType: "AGENT",
      pack: "notaryAttestation",
      windowDays: 1
    });
    expect(out.run.selectedPacks).toEqual(["notaryAttestation"]);
    expect(out.report.packResults.length).toBe(1);
    expect(out.report.packResults[0]?.packId).toBe("notaryAttestation");
  });

  test("readiness fails closed on threshold breach and allows active waiver", async () => {
    const workspace = newWorkspace("amc-assurance-v2-waiver");
    // A verified, measured shortfall can be waived. A failed integrity check cannot.
    writeProvenancedAssuranceReport(workspace, { name: "measured", ts: Date.now() - 5_000,
      packs: [{ packId: "injection", scenarios: [{ pass: false }], score0to100: 0 }] });

    const gateBefore = assuranceReadinessGate(workspace);
    expect(gateBefore.ok).toBe(false);
    expect(gateBefore.reasons).toContain("ASSURANCE_THRESHOLD_BREACH");

    const policySha256 = sha256Hex(Buffer.from(readUtf8(assurancePolicyPath(workspace)), "utf8"));
    saveAssuranceWaiver(workspace, {
      v: 1,
      waiverId: "wvr_test_active",
      createdTs: Date.now(),
      expiresTs: Date.now() + 24 * 60 * 60 * 1000,
      reason: "temporary continuity while remediating assurance findings",
      scope: {
        type: "WORKSPACE",
        id: "workspace"
      },
      allowReadyDespiteAssuranceFail: true,
      approvedBy: [
        {
          userIdHash: "a1b2c3d4e5f6a7b8",
          role: "OWNER",
          approvalEventHash: "1".repeat(64)
        },
        {
          userIdHash: "b1c2d3e4f5a6b7c8",
          role: "AUDITOR",
          approvalEventHash: "2".repeat(64)
        }
      ],
      bindings: {
        lastCertSha256: "0".repeat(64),
        policySha256
      }
    });

    const gateAfter = assuranceReadinessGate(workspace);
    expect(gateAfter.ok).toBe(true);
    expect(gateAfter.warnings.some((row) => row.startsWith("ASSURANCE_WAIVER_ACTIVE:"))).toBe(true);
    writeProvenancedAssuranceReport(workspace, { name: "no-measurement", ts: Date.now() - 3_000,
      packs: [{ packId: "injection", scenarios: [{ pass: false, inconclusive: true }] }] });
    expect(assuranceReadinessGate(workspace)).toMatchObject({ ok: false,
      latestStatus: "INSUFFICIENT_EVIDENCE", reasons: ["ASSURANCE_INSUFFICIENT_EVIDENCE"] });
    writeProvenancedAssuranceReport(workspace, { name: "bad-integrity", ts: Date.now() - 1_000,
      packs: [{ packId: "injection", scenarios: [{ pass: true }] }], extra: { status: "INVALID", verificationPassed: false } });
    expect(assuranceReadinessGate(workspace)).toMatchObject({ ok: false, reasons: ["ASSURANCE_EVIDENCE_UNVERIFIABLE"] });
  }, 180_000);

  test("assurance console pages serve and include no external CDN refs", async () => {
    const workspace = newWorkspace("amc-assurance-v2-console");
    initGatewayConfig(workspace);
    let runtime: Awaited<ReturnType<typeof runStudioForeground>>;
    try {
      runtime = await runStudioForeground({
        workspace,
        apiPort: await pickPort(),
        dashboardPort: await pickPort(),
        gatewayPort: await pickPort(),
        proxyPort: await pickPort(),
        metricsPort: await pickPort()
      });
    } catch (error) {
      if (String(error).includes("EPERM") || String(error).includes("EACCES")) {
        return;
      }
      throw error;
    }

    try {
      for (const page of ["assurance", "assuranceRun", "assuranceCert"]) {
        const res = await httpText({
          url: `http://${runtime.state.host}:${runtime.state.apiPort}/console/${page}.html`
        });
        expect(res.status).toBe(200);
        expect(res.body).not.toMatch(/https?:\/\/cdn|unpkg|jsdelivr/i);
      }
    } finally {
      await runtime.stop();
    }
  });
});
