import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { assertFileNotExample, assertNotExample, EXAMPLE_BANNER } from "../src/claims/eligibility/exampleMode.js";
import { assessDomainForAgent, buildDomainReportForAgent, getDomainGaps, getDomainRoadmap } from "../src/domains/domainCliIntegration.js";
import { initWorkspace } from "../src/workspace.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { DEMO_AGENT_ID, noVaultDemoGatewayConfig, prepareNoVaultDemoWorkspace, runDemo } from "../src/demo/demoRun.js";
import { startGateway } from "../src/gateway/server.js";
import { initGatewayConfig, verifyGatewayConfigSignature } from "../src/gateway/config.js";
import { issueLeaseForCli, verifyLeaseForCli } from "../src/leases/leaseCli.js";
import { leasePayloadSchema } from "../src/leases/leaseSchema.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { evidenceProducer, effectiveTrustTier, eventMeta, readerTrustFor } from "../src/claims/evidenceProvenance.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { withWorkspaceScope } from "../src/enforce/evidenceEmitter.js";
import { testIndustryPackLicence } from "./helpers/industryPackLicence.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

/**
 * P0-15: illustrative domain values exist only behind `--example`, stamped
 * `synthetic_example`, never written to `.amc/`, and refused by every signing
 * path that could carry a result.
 */

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const roots: string[] = [];
const licenseEnv: Record<string, string> = {};
const EXAMPLE = { claimKind: "synthetic_example", banner: EXAMPLE_BANNER };
let workspace = "";

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function treeHash(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      hash.update(relative(root, full));
      if (statSync(full).isDirectory()) walk(full);
      else hash.update(readFileSync(full));
    }
  };
  if (existsSync(root)) walk(root);
  return hash.digest("hex");
}

function runCli(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...process.env, ...licenseEnv, NO_COLOR: "1" },
    encoding: "utf8",
    timeout: 60_000
  });
}

function writeExampleRun(dir: string, runId: string): void {
  const path = join(dir, `${runId}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ runId, agentId: "example-agent", ts: Date.now(), ...EXAMPLE }));
}

beforeAll(() => {
  // A licence signed by a key pinned in a temp AMC home trust list (P1-51); the CLI child reads both from its env.
  const licence = testIndustryPackLicence();
  roots.push(licence.amcHome);
  Object.assign(licenseEnv, licence.env);
  workspace = tempDir("amc-p015-example-");
  process.env.AMC_VAULT_PASSPHRASE = "p015-example-mode";
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});

afterAll(() => {
  delete process.env.AMC_VAULT_PASSPHRASE;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("--example on the five domain commands", () => {
  const commands: string[][] = [
    ["domain", "assess", "--agent", "a", "--domain", "health"],
    ["domain", "gaps", "--agent", "a", "--domain", "health"],
    ["domain", "report", "--agent", "a", "--domain", "health", "--output", "example-report.md"],
    ["domain", "assurance", "--agent", "a", "--domain", "health"],
    ["domain", "roadmap", "--agent", "a", "--domain", "health"]
  ];

  test.each(commands)("amc %s %s --example is labelled and writes nothing under .amc/", (...args) => {
    const before = treeHash(join(workspace, ".amc"));
    const text = runCli(workspace, [...args, "--example"]);
    expect(text.status, text.stderr).toBe(0);
    const lines = text.stdout.trim().split("\n");
    expect(lines[0]).toBe(EXAMPLE_BANNER);
    expect(lines.at(-1)).toBe(EXAMPLE_BANNER);
    expect(text.stdout.split(EXAMPLE_BANNER)).toHaveLength(3);
    expect(text.stdout).toContain("Claim: Synthetic example (not evidence)");

    const json = runCli(workspace, [...args, "--example", "--json"]);
    expect(json.status, json.stderr).toBe(0);
    const parsed = JSON.parse(json.stdout) as { banner?: string; claimKind?: string; statusDimensions?: { result?: string } };
    expect(parsed.banner).toBe(EXAMPLE_BANNER);
    expect(parsed.claimKind).toBe("synthetic_example");
    expect(parsed.statusDimensions?.result).toBe("not_evaluated");

    expect(treeHash(join(workspace, ".amc"))).toBe(before);
  });

  test("an --output file carries the banner first and last", () => {
    const result = runCli(workspace, ["domain", "report", "--agent", "a", "--domain", "health", "--output", "stamped.md", "--example"]);
    expect(result.status, result.stderr).toBe(0);
    const lines = readFileSync(join(workspace, "stamped.md"), "utf8").trim().split("\n");
    expect(lines[0]).toBe(EXAMPLE_BANNER);
    expect(lines.at(-1)).toBe(EXAMPLE_BANNER);
  });
});

describe("other synthetic producers carry the label", () => {
  test("amc demo run through a gateway (the default vault mode) is labelled in text and --json", async () => {
    // Keep the existing local upstream, but exercise actual signed gateway persistence.
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => { res.setHeader("content-type", "application/json"); res.end("{}"); });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const upstream = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const demoWorkspace = tempDir("amc-p015-demo-ledger-");
    let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
    try {
      initWorkspace({ workspacePath: demoWorkspace, trustBoundaryMode: "isolated" });
      initWorkspace({ workspacePath: demoWorkspace, agentId: DEMO_AGENT_ID, trustBoundaryMode: "isolated" });
      const customAgentId = "p015-scripted-custom";
      initWorkspace({ workspacePath: demoWorkspace, agentId: customAgentId, trustBoundaryMode: "isolated" });
      initGatewayConfig(demoWorkspace, noVaultDemoGatewayConfig(upstream));
      const workspaceId = workspaceIdFromDirectory(demoWorkspace);
      gateway = await startGateway({ workspace: demoWorkspace, workspaceId, listenHost: "127.0.0.1", listenPort: 0, proxyPort: 0 });
      const gatewayUrl = `http://${gateway.host}:${gateway.port}`;
      const readEvents = () => {
        const ledger = openLedger(demoWorkspace);
        try {
          return ledger.getAllEvents();
        } finally {
          ledger.close();
        }
      };
      const readLlmRows = () => readEvents().filter((row) => row.event_type === "llm_request" || row.event_type === "llm_response");
      const beforeDemoIds = new Set(readLlmRows().map((row) => row.id));
      const run = (extra: string[]) => promisify(execFile)(process.execPath, [CLI, "demo", "run", "--gateway", gatewayUrl, ...extra], {
        cwd: demoWorkspace, env: { ...process.env, NO_COLOR: "1" }, encoding: "utf8", timeout: 60_000
      });
      const text = await run([]);
      const lines = text.stdout.trim().split("\n");
      expect([lines[0], lines.at(-1)]).toEqual([EXAMPLE_BANNER, EXAMPLE_BANNER]);
      expect(text.stdout).not.toMatch(/full scored report/);
      const json = await run(["--json"]);
      const parsed = JSON.parse(json.stdout.slice(json.stdout.indexOf("{"))) as { banner?: string; claimKind?: string; envelope?: { claimKind?: string }; trustLabel?: string };
      expect(parsed.banner).toBe(EXAMPLE_BANNER);
      expect(parsed.claimKind).toBe("synthetic_example");
      expect(parsed.envelope?.claimKind).toBe("synthetic_example");
      expect(parsed.trustLabel).toBe("DEMO_ONLY");

      const demoRows = readLlmRows().filter((row) => !beforeDemoIds.has(row.id));
      const requests = demoRows.filter((row) => row.event_type === "llm_request");
      const responses = demoRows.filter((row) => row.event_type === "llm_response");
      expect(requests.length).toBeGreaterThan(0);
      expect(responses.length).toBeGreaterThan(0);
      expect(new Set(demoRows.map((row) => row.id)).size).toBe(demoRows.length);
      expect(new Set(demoRows.map((row) => row.session_id))).toEqual(new Set([gateway.gatewaySessionId]));
      for (const row of demoRows) {
        const meta = eventMeta(row);
        expect(meta.agentId).toBe(DEMO_AGENT_ID);
        expect(typeof meta.request_id).toBe("string");
        expect(String(meta.request_id).length).toBeGreaterThan(0);
        expect(typeof meta.leaseId).toBe("string");
        expect(String(meta.leaseId).length).toBeGreaterThan(0);
      }
      expect(new Set(requests.map((row) => eventMeta(row).request_id))).toEqual(new Set(responses.map((row) => eventMeta(row).request_id)));
      for (const requestId of new Set(requests.map((row) => eventMeta(row).request_id))) {
        expect(demoRows.filter((row) => eventMeta(row).request_id === requestId).map((row) => row.event_type).sort()).toEqual(["llm_request", "llm_response"]);
      }

      // Soft policy assertions retain independent failures after successful real setup.
      const reader = readerTrustFor(demoWorkspace);
      expect.soft(new Set(demoRows.map((row) => eventMeta(row).claimKind))).toEqual(new Set(["synthetic_example"]));
      expect.soft(new Set(demoRows.map((row) => evidenceProducer(row)))).toEqual(new Set(["synthetic"]));
      expect.soft(new Set(demoRows.map((row) => effectiveTrustTier(row, reader)))).toEqual(new Set([null]));

      const markedLease = issueLeaseForCli({
        workspace: demoWorkspace, workspaceId, agentId: customAgentId, ttl: "15m", scopes: "gateway:llm", routes: "/local",
        models: "gpt-4o-demo", rpm: 60, tpm: 200000, maxCostUsdPerDay: null, claimKind: "synthetic_example"
      });
      const markedVerification = verifyLeaseForCli({ workspace: demoWorkspace, token: markedLease.token });
      expect(markedVerification.ok).toBe(true);
      const markedPayload = leasePayloadSchema.parse(markedVerification.payload);
      expect.soft(markedPayload.claimKind).toBe("synthetic_example");
      const beforeCustomIds = new Set(readLlmRows().map((row) => row.id));
      const directResult = await withWorkspaceScope(demoWorkspace, () => runDemo(gatewayUrl, markedLease.token, customAgentId));
      expect.soft(directResult.agentId).toBe(customAgentId);
      expect.soft(directResult.demoOnly).toBe(true);
      expect.soft(directResult.trustLabel).toBe("DEMO_ONLY");
      const customRows = readLlmRows().filter((row) => !beforeCustomIds.has(row.id));
      const customRequests = customRows.filter((row) => row.event_type === "llm_request");
      const customResponses = customRows.filter((row) => row.event_type === "llm_response");
      expect(customRequests.length).toBeGreaterThan(0);
      expect(customResponses.length).toBeGreaterThan(0);
      expect(new Set(customRows.map((row) => row.id)).size).toBe(customRows.length);
      expect(new Set(customRows.map((row) => row.session_id))).toEqual(new Set([gateway.gatewaySessionId]));
      for (const row of customRows) {
        const meta = eventMeta(row);
        expect(meta.agentId).toBe(customAgentId);
        expect(meta.leaseId).toBe(markedPayload.leaseId);
        expect(typeof meta.request_id).toBe("string");
        expect(String(meta.request_id).length).toBeGreaterThan(0);
      }
      expect(new Set(customRequests.map((row) => eventMeta(row).request_id))).toEqual(new Set(customResponses.map((row) => eventMeta(row).request_id)));
      for (const requestId of new Set(customRequests.map((row) => eventMeta(row).request_id))) {
        expect(customRows.filter((row) => eventMeta(row).request_id === requestId).map((row) => row.event_type).sort()).toEqual(["llm_request", "llm_response"]);
      }
      expect.soft(new Set(customRows.map((row) => eventMeta(row).claimKind))).toEqual(new Set(["synthetic_example"]));
      expect.soft(new Set(customRows.map((row) => evidenceProducer(row)))).toEqual(new Set(["synthetic"]));
      expect.soft(new Set(customRows.map((row) => effectiveTrustTier(row, reader)))).toEqual(new Set([null]));

      const ordinaryLease = issueLeaseForCli({
        workspace: demoWorkspace, workspaceId, agentId: DEMO_AGENT_ID, ttl: "15m", scopes: "gateway:llm", routes: "/local",
        models: "*", rpm: 60, tpm: 200000, maxCostUsdPerDay: null
      }).token;
      const beforeOrdinaryIds = new Set(readLlmRows().map((row) => row.id));
      const ordinaryResponse = await fetch(`${gatewayUrl}/local/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-amc-agent-id": DEMO_AGENT_ID, "x-amc-lease": ordinaryLease, "x-amc-claim-kind": "synthetic_example" },
        body: JSON.stringify({ model: "gpt-4o-demo", messages: [{ role: "user", content: "ordinary transport compatibility" }] })
      });
      expect(ordinaryResponse.status).toBe(200);
      await ordinaryResponse.json();
      const ordinaryRows = readLlmRows().filter((row) => !beforeOrdinaryIds.has(row.id));
      expect(ordinaryRows.map((row) => row.event_type).sort()).toEqual(["llm_request", "llm_response"]);
      expect.soft(ordinaryRows.some((row) => eventMeta(row).claimKind === "synthetic_example")).toBe(false);
      expect.soft(new Set(ordinaryRows.map((row) => evidenceProducer(row)))).toEqual(new Set(["amc-runtime"]));
      expect.soft(new Set(ordinaryRows.map((row) => effectiveTrustTier(row, reader)))).toEqual(new Set(["OBSERVED"]));

      const tokenParts = markedLease.token.split(".");
      expect(tokenParts).toHaveLength(2);
      const changedSignature = Buffer.from(tokenParts[1]!, "base64url");
      expect(changedSignature.length).toBeGreaterThan(0);
      changedSignature[0] = changedSignature[0]! ^ 1;
      const tamperedLease = `${tokenParts[0]}.${changedSignature.toString("base64url")}`;
      expect(verifyLeaseForCli({ workspace: demoWorkspace, token: tamperedLease }).ok).toBe(false);
      const refusals = [
        { name: "missing", token: undefined, agentId: customAgentId },
        { name: "unmarked", token: ordinaryLease, agentId: DEMO_AGENT_ID },
        { name: "tampered signature", token: tamperedLease, agentId: customAgentId },
        { name: "agent mismatch", token: markedLease.token, agentId: DEMO_AGENT_ID }
      ];
      const scriptedFetch = vi.spyOn(globalThis, "fetch");
      try {
        for (const refusal of refusals) {
          scriptedFetch.mockClear();
          const beforeRefusalIds = readEvents().map((row) => row.id);
          let refusalError: unknown;
          try {
            await withWorkspaceScope(demoWorkspace, () => runDemo(gatewayUrl, refusal.token, refusal.agentId));
          } catch (error) {
            refusalError = error;
          }
          expect.soft(refusalError, refusal.name).toBeInstanceOf(Error);
          expect.soft(scriptedFetch, refusal.name).not.toHaveBeenCalled();
          expect.soft(readEvents().map((row) => row.id), refusal.name).toEqual(beforeRefusalIds);
        }
      } finally {
        scriptedFetch.mockRestore();
      }
      const completedGateway = gateway;
      gateway = undefined;
      await completedGateway.close();
      expect((await verifyLedgerIntegrity(demoWorkspace)).ok).toBe(true);
      const demoIds = new Set([...demoRows, ...customRows].map((row) => row.id));
      for (const agentId of ["default", DEMO_AGENT_ID, customAgentId]) {
        const report = await runDiagnostic({ workspace: demoWorkspace, window: "14d", targetName: "default", claimMode: "auto", agentId });
        expect.soft(report.questionScores.flatMap((row) => row.evidenceEventIds).filter((id) => demoIds.has(id))).toEqual([]);
      }
      // No total-zero observed-coverage assertion: gateway operational audits remain real observations.
    } finally {
      if (gateway) await gateway.close();
      await new Promise((done) => server.close(done));
    }
  }, 60_000);

  test("a prepared no-vault demo signs synthetic provenance for a custom agent", () => {
    const dir = tempDir("amc-p015-prepared-custom-");
    const customAgentId = "p015-prepared-custom";
    const prepared = prepareNoVaultDemoWorkspace({
      workspace: dir, upstreamBaseUrl: "http://127.0.0.1:8800", passphrase: "p015-example-mode", agentId: customAgentId
    });
    expect(prepared.workspace).toBe(dir);
    expect(prepared.agentId).toBe(customAgentId);
    const verification = verifyLeaseForCli({ workspace: dir, token: prepared.leaseToken });
    expect(verification.ok).toBe(true);
    const payload = leasePayloadSchema.parse(verification.payload);
    expect(payload).toMatchObject({
      claimKind: "synthetic_example", agentId: customAgentId, workspaceId: workspaceIdFromDirectory(dir)
    });
    expect(verifyGatewayConfigSignature(dir).valid).toBe(true);
  });

  test("a synthetic_example lease minted for an authenticated principal keeps both signed fields (P0-15 with P1-78)", () => {
    const dir = tempDir("amc-p015-principal-");
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
    const { owner } = initUsersConfig({ workspace: dir, username: "p015-owner", password: "p015-fixture-password" });
    const lease = issueLeaseForCli({ workspace: dir, workspaceId: workspaceIdFromDirectory(dir), agentId: DEMO_AGENT_ID,
      claimKind: "synthetic_example", principalKey: `LOCAL_USER:${owner.userId}`, ttl: "15m", scopes: "gateway:llm",
      routes: "/local", models: "gpt-4o-demo", rpm: 60, tpm: 200000, maxCostUsdPerDay: null });
    const verification = verifyLeaseForCli({ workspace: dir, token: lease.token });
    expect(verification.ok).toBe(true);
    expect(leasePayloadSchema.parse(verification.payload)).toMatchObject({
      claimKind: "synthetic_example", principal: { userId: owner.userId }, agentId: DEMO_AGENT_ID });
  });

  test("lab-simulate placeholder results carry a synthetic_example envelope", async () => {
    const lab = await import("../src/lab/cognitionLab.js");
    lab.resetLabState();
    const template = lab.getLabTemplates()[0]!;
    const experiment = lab.createLabExperiment({ kind: template.kind, name: "example", description: "example", modelId: "m" });
    const results = lab.simulateExperiment(experiment.experimentId);
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect((result.metadata.envelope as { claimKind?: string } | undefined)?.claimKind).toBe("synthetic_example");
    }
    lab.resetLabState();
  });

  test("amc mirofish run prints the banner first and last, and its JSON is synthetic_example", () => {
    const scenario = join(workspace, "example-scenario.yml");
    writeFileSync(scenario, [
      "name: example", "description: example scenario", "version: 1.0.0", "behavior:", "  autonomy: 0.5", "  errorRate: 0.1",
      "  escalationFrequency: 0.3", "  toolUsage: 0.5", "  responseLatency: 0.3", "  hallucinationRate: 0.05", "  complianceAdherence: 0.8", ""
    ].join("\n"));
    const args = ["mirofish", "run", "--scenario", scenario, "--iterations", "20", "--seed", "7"];
    const text = runCli(workspace, args);
    expect(text.status, text.stderr).toBe(0);
    const lines = text.stdout.trim().split("\n");
    expect([lines[0], lines.at(-1)]).toEqual([EXAMPLE_BANNER, EXAMPLE_BANNER]);
    const json = JSON.parse(runCli(workspace, [...args, "--output", "json"]).stdout) as { banner?: string; envelope?: { claimKind?: string } };
    expect(json.banner).toBe(EXAMPLE_BANNER);
    expect(json.envelope?.claimKind).toBe("synthetic_example");
  });
});

describe("assertNotExample", () => {
  test("refuses a synthetic_example envelope by action name and passes anything else", () => {
    expect(() => assertNotExample({ claimKind: "synthetic_example" }, "certified")).toThrow("synthetic_example results cannot be certified");
    expect(() => assertNotExample({ envelope: { claimKind: "synthetic_example" } }, "signed")).toThrow(/synthetic_example/);
    expect(() => assertNotExample({ claimKind: "observed" }, "certified")).not.toThrow();
    expect(() => assertNotExample(null, "certified")).not.toThrow();
  });
});

describe("example mode in process", () => {
  test("assessment, gaps and roadmap carry illustrative values only with example: true", () => {
    const dir = tempDir("amc-p015-inproc-");
    const example = assessDomainForAgent({ agentId: "a", domain: "health", workspace: dir, example: true });
    expect(example).toMatchObject({ status: "not_evaluated", claimKind: "synthetic_example", banner: EXAMPLE_BANNER });
    expect(typeof example.result?.compositeScore).toBe("number");
    expect(Array.isArray(getDomainGaps("a", "health", { workspace: dir, example: true }))).toBe(true);
    expect(Array.isArray(getDomainRoadmap("a", "health", { workspace: dir, example: true }))).toBe(true);
    expect(getDomainGaps("a", "health", { workspace: dir })).toBeNull();
    expect(getDomainRoadmap("a", "health", { workspace: dir })).toBeNull();
  });

  test("an example report file starts and ends with the banner; a real one says not evaluated", () => {
    const dir = tempDir("amc-p015-report-");
    const examplePath = join(dir, "example.md");
    buildDomainReportForAgent({ agentId: "a", domain: "health", workspace: dir, outputPath: examplePath, example: true });
    const lines = readFileSync(examplePath, "utf8").trim().split("\n");
    expect(lines[0]).toBe(EXAMPLE_BANNER);
    expect(lines.at(-1)).toBe(EXAMPLE_BANNER);
    const real = buildDomainReportForAgent({ agentId: "a", domain: "health", workspace: dir });
    expect(real.reportObject).toBeUndefined();
    expect(real.reportMarkdown).toContain("## Result: Not evaluated");
    expect(real.reportMarkdown).not.toMatch(/No compliance gaps identified|Certification Readiness|Composite Score/);
  });

  test("assertFileNotExample refuses an example JSON or banner-stamped file and ignores missing or unlabelled files", () => {
    const dir = tempDir("amc-p015-file-");
    const example = join(dir, "example.json");
    writeFileSync(example, JSON.stringify(EXAMPLE));
    expect(() => assertFileNotExample(example, "signed")).toThrow("synthetic_example results cannot be signed");
    const stamped = join(dir, "example.md");
    buildDomainReportForAgent({ agentId: "a", domain: "health", workspace: dir, outputPath: stamped, example: true });
    expect(() => assertFileNotExample(stamped, "signed")).toThrow("synthetic_example results cannot be signed");
    const quoted = join(dir, "quoted.md");
    writeFileSync(quoted, `The banner reads "${EXAMPLE_BANNER}" in example output.\n`);
    expect(() => assertFileNotExample(quoted, "signed")).not.toThrow();
    const text = join(dir, "notes.txt");
    writeFileSync(text, "plain text, not JSON");
    expect(() => assertFileNotExample(text, "signed")).not.toThrow();
    expect(() => assertFileNotExample(join(dir, "missing.json"), "signed")).not.toThrow();
  });
});

describe("signing paths refuse a synthetic_example result", () => {
  const runsDir = () => join(workspace, ".amc", "agents", "example-agent", "runs");

  test("amc certify (issueCertificate)", async () => {
    writeExampleRun(runsDir(), "example-certify");
    const { issueCertificate } = await import("../src/assurance/certificate.js");
    await expect(issueCertificate({
      workspace, runId: "example-certify", policyPath: "missing-policy.yaml", outFile: join(workspace, "x.amccert"), agentId: "example-agent"
    })).rejects.toThrow(/synthetic_example results cannot be/);
  });

  test("amc bundle export (exportEvidenceBundle)", async () => {
    writeExampleRun(runsDir(), "example-bundle");
    const { exportEvidenceBundle } = await import("../src/bundles/bundle.js");
    expect(() => exportEvidenceBundle({ workspace, runId: "example-bundle", outFile: join(workspace, "x.amcbundle"), agentId: "example-agent" }))
      .toThrow(/synthetic_example results cannot be/);
  });

  test("amc assurance cert-issue (issueAssuranceCertificate)", async () => {
    // Its own workspace: other collectors read every assurance run, and this fixture is not a valid one.
    const own = tempDir("amc-p015-assurance-");
    initWorkspace({ workspacePath: own, trustBoundaryMode: "isolated" });
    writeExampleRun(join(own, ".amc", "assurance", "runs", "example-assurance"), "run");
    const { assuranceIssueCertCli } = await import("../src/assurance/assuranceCli.js");
    await expect(assuranceIssueCertCli({ workspace: own, runId: "example-assurance" })).rejects.toThrow(/synthetic_example results cannot be/);
  });

  test("amc attest (attestIngestSession)", async () => {
    const ledger = openLedger(workspace);
    ledger.appendEvidence({
      sessionId: "example-ingest",
      runtime: "unknown",
      eventType: "review",
      payload: JSON.stringify(EXAMPLE),
      payloadExt: "json",
      meta: { ...EXAMPLE, source: "import" }
    });
    ledger.close();
    const { attestIngestSession } = await import("../src/ingest/ingest.js");
    expect(() => attestIngestSession({
      workspace, ingestSessionId: "example-ingest", agentId: "example-agent", attestedBy: "auditor", statement: "example"
    })).toThrow(/synthetic_example results cannot be/);
  });

  test("amc passport create (createPassportArtifact)", async () => {
    const agentRuns = join(workspace, ".amc", "agents", "example-passport", "runs");
    // Sealed and anchored for this agent: a passport reads only the agent's trusted run, so the refusal must come from
    // the synthetic content itself.
    writeAnchoredRun(workspace, agentRuns, { runId: "example-passport-run", agentId: "example-passport", ts: Date.now(),
      windowStartTs: 0, windowEndTs: 1, status: "VALID", ...EXAMPLE });
    const { defaultPassportPolicy } = await import("../src/passport/passportPolicySchema.js");
    const { savePassportPolicy } = await import("../src/passport/passportStore.js");
    savePassportPolicy(workspace, defaultPassportPolicy());
    const { passportCreateCli } = await import("../src/passport/passportCli.js");
    expect(() => passportCreateCli({ workspace, scope: "agent", id: "example-passport", outFile: "x.amcpass" }))
      .toThrow(/synthetic_example results cannot be/);
  });

  test("amc audit binder create (auditBinderCreateCli)", async () => {
    writeAnchoredRun(workspace, join(workspace, ".amc", "agents", "example-binder", "runs"),
      { runId: "example-binder-run", agentId: "example-binder", ts: Date.now(), windowStartTs: 0, windowEndTs: 1, status: "VALID", ...EXAMPLE });
    const { auditBinderCreateCli } = await import("../src/audit/auditCli.js");
    const { AuditBinderPublicationError } = await import("../src/audit/binderPublication.js");
    // P2-08 reports every binder failure as a publication error; the synthetic refusal is its cause and nothing was published.
    const failure = await auditBinderCreateCli({ workspace, scope: "agent", id: "example-binder" }).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(AuditBinderPublicationError);
    const published = failure as InstanceType<typeof AuditBinderPublicationError>;
    expect(published.publishedPaths).toEqual([]); expect(published.completedLogHashes).toEqual([]);
    const messages: string[] = [];
    for (let cause: unknown = failure; cause instanceof Error; cause = cause.cause) messages.push(cause.message);
    expect(messages.join("\n")).toMatch(/synthetic_example results cannot be/);
  });

  test("amc notary sign (notarySignCli) refuses the banner-stamped Markdown --example --output writes", async () => {
    const inFile = join(workspace, "example-report.md");
    buildDomainReportForAgent({ agentId: "a", domain: "health", workspace: tempDir("amc-p015-md-"), outputPath: inFile, example: true });
    const { notarySignCli } = await import("../src/notary/notaryCli.js");
    expect(() => notarySignCli({ notaryDir: tempDir("amc-p015-notary-"), kind: "report", inFile, outFile: join(workspace, "md.sig") }))
      .toThrow(/synthetic_example results cannot be/);
  });

  test("amc notary sign (notarySignCli) refuses an example payload before loading any key", async () => {
    const inFile = join(workspace, "example-output.json");
    writeFileSync(inFile, JSON.stringify(EXAMPLE));
    const { notarySignCli } = await import("../src/notary/notaryCli.js");
    expect(() => notarySignCli({ notaryDir: tempDir("amc-p015-notary-"), kind: "bundle", inFile, outFile: join(workspace, "x.sig") }))
      .toThrow(/synthetic_example results cannot be/);
  });
});

// These fixed filesystem fixtures test the output boundary, not races with another writer.
describe("example report output cannot become AMC state", () => {
  test.each(["relative", "absolute", "normalized", "case-alias"] as const)("CLI refuses a %s .amc destination before creating state", (form) => {
    const dir = tempDir("amc-p015-output-refusal-");
    const state = join(dir, ".amc");
    const before = treeHash(dir);
    const output = form === "absolute"
      ? join(state, "new-parent", "example.md")
      : form === "normalized" ? "new-parent/../.amc/new-parent/example.md"
        : form === "case-alias" ? ".AMC/new-parent/example.md" : ".amc/new-parent/example.md";
    for (const json of [false, true]) {
      const args = ["domain", "report", "--agent", "a", "--domain", "health", "--example", "--output", output];
      const result = runCli(dir, json ? [...args, "--json"] : args);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toMatch(/example/i);
      expect(result.stderr).toContain(".amc");
      expect(existsSync(state)).toBe(false);
      expect(existsSync(join(dir, "new-parent"))).toBe(false);
      expect(treeHash(dir)).toBe(before);
    }
  });

  test("CLI refuses a directory alias into existing .amc without changing its contents", () => {
    const dir = tempDir("amc-p015-output-alias-");
    const state = join(dir, ".amc");
    mkdirSync(state);
    writeFileSync(join(state, "sentinel.txt"), "preserved state\n");
    symlinkSync(state, join(dir, "state-alias"), "dir");
    const before = treeHash(dir);
    const result = runCli(dir, ["domain", "report", "--agent", "a", "--domain", "health", "--example", "--output", "state-alias/new-parent/example.md"]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/example/i);
    expect(result.stderr).toContain(".amc");
    expect(existsSync(join(state, "new-parent"))).toBe(false);
    expect(treeHash(dir)).toBe(before);
  });

  test("CLI refuses a sibling alias when .amc itself points to external state", () => {
    const dir = tempDir("amc-p015-external-state-");
    const external = tempDir("amc-p015-external-target-");
    writeFileSync(join(external, "sentinel.txt"), "preserved external state\n");
    symlinkSync(external, join(dir, ".amc"), "dir");
    symlinkSync(external, join(dir, "sibling-alias"), "dir");
    const before = treeHash(external);
    const rootBefore = treeHash(dir);
    const result = runCli(dir, ["domain", "report", "--agent", "a", "--domain", "health", "--example", "--json", "--output", "sibling-alias/new-parent/example.md"]);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(".amc is a link. AMC keeps its records only in real files and folders.");
    expect(existsSync(join(external, "new-parent"))).toBe(false);
    expect(treeHash(external)).toBe(before);
    expect(treeHash(dir)).toBe(rootBefore);
  });

  test("a direct library call cannot write an example report into the supplied workspace's .amc", () => {
    const dir = tempDir("amc-p015-library-refusal-");
    const state = join(dir, ".amc");
    mkdirSync(state);
    writeFileSync(join(state, "sentinel.txt"), "preserved library state\n");
    const before = treeHash(state);
    expect(() => buildDomainReportForAgent({
      agentId: "a", domain: "health", workspace: dir, example: true,
      outputPath: join(state, "new-parent", "example.md")
    })).toThrow(/example.*\.amc|\.amc.*example/i);
    expect(existsSync(join(state, "new-parent"))).toBe(false);
    expect(treeHash(state)).toBe(before);
  });

  test("an external nested .amc-lookalike output stays allowed and carries both banners", () => {
    const dir = tempDir("amc-p015-allowed-output-");
    const external = tempDir("amc-p015-allowed-external-");
    const output = join(external, ".amc-lookalike", "nested", "example.md");
    const before = treeHash(dir);
    const result = runCli(dir, ["domain", "report", "--agent", "a", "--domain", "health", "--example", "--output", output]);
    expect(result.status, result.stderr).toBe(0);
    const lines = readFileSync(output, "utf8").trim().split("\n");
    expect(lines[0]).toBe(EXAMPLE_BANNER);
    expect(lines.at(-1)).toBe(EXAMPLE_BANNER);
    expect(existsSync(join(dir, ".amc"))).toBe(false);
    expect(treeHash(dir)).toBe(before);
  });

  test("ordinary not-evaluated reports still write to an explicitly requested .amc output", () => {
    const dir = tempDir("amc-p015-real-output-");
    const libraryPath = join(dir, ".amc", "reports", "library.md");
    const report = buildDomainReportForAgent({ agentId: "a", domain: "health", workspace: dir, outputPath: libraryPath });
    expect(report.assessment.status).toBe("not_evaluated");
    expect(readFileSync(libraryPath, "utf8")).toContain("## Result: Not evaluated");
    expect(readFileSync(libraryPath, "utf8")).not.toContain(EXAMPLE_BANNER);
    const cliPath = join(dir, ".amc", "reports", "cli.md");
    const result = runCli(dir, ["domain", "report", "--agent", "a", "--domain", "health", "--output", cliPath]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(cliPath, "utf8")).toContain("## Result: Not evaluated");
    expect(readFileSync(cliPath, "utf8")).not.toContain(EXAMPLE_BANNER);
  });
});
