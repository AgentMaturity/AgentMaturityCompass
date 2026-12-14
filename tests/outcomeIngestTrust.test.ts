import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { fixtureLogin } from "./helpers/ownerFactor.js";
import { createHmac } from "node:crypto";
import { createServer, IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initUsersConfig } from "../src/auth/authApi.js";
import { initIntegrationsConfig } from "../src/integrations/integrationStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { renderOutcomeReportMarkdown, runOutcomeReport } from "../src/outcomes/outcomeReport.js";
import { outcomesAttestCli, outcomesInitCli } from "../src/outcomes/outcomeCli.js";
import { outcomeContractSchema } from "../src/outcomes/outcomeContractSchema.js";
import { computeMetric, outcomeTrustTier } from "../src/outcomes/outcomeScoring.js";
import type { OutcomeEvent } from "../src/types.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { getVaultSecret } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * P0-18 step 4: outcome signals an operator types in, or a webhook reports, are SELF_REPORTED. AMC did not observe
 * them, and an operator's own signature is not an independent attestation.
 */
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE = "outcome-ingest-trust-test-passphrase";
  const dir = mkdtempSync(join(tmpdir(), "amc-outcome-trust-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

function outcomeRows(dir: string): Array<{ metric_id: string; trust_tier: string; meta: Record<string, unknown> }> {
  const ledger = openLedger(dir);
  try {
    return ledger.getOutcomeEventsBetween(0, Date.now() + 60_000, "default")
      .map((row) => ({ metric_id: row.metric_id, trust_tier: row.trust_tier, meta: JSON.parse(row.meta_json) as Record<string, unknown> }));
  } finally {
    ledger.close();
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no test port");
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}

async function post(url: string, body: string, headers: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(url, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

describe("outcome ingestion trust tier", () => {
  test("amc outcomes attest records a self-attested SELF_REPORTED signal", () => {
    const dir = workspace();
    pinWorkspaceMonitor(dir);
    outcomesInitCli({ workspace: dir });
    const out = outcomesAttestCli({ workspace: dir, metricId: "functional.task_success_rate", value: "0.9", reason: "weekly review" });
    expect(out.trustTier).toBe("SELF_REPORTED");
    const { report } = runOutcomeReport({ workspace: dir, window: "7d" });
    expect(report.reportedInputs).toContainEqual({ eventId: out.outcomeEventId, metricId: "functional.task_success_rate",
      source: "manual", trust: "SELF_REPORTED" });
    expect(report.observedWork).toMatchObject({ status: "none", verdicts: [], actions: [] });
    expect(renderOutcomeReportMarkdown(report)).toContain("Self-reported");
    expect(renderOutcomeReportMarkdown(report)).toContain(out.outcomeEventId);
    const row = outcomeRows(dir).find((candidate) => candidate.metric_id === "functional.task_success_rate");
    expect(row?.trust_tier).toBe("SELF_REPORTED");
    expect(row?.meta.attestation).toMatchObject({ kind: "self_attested" });
  });

  test("scoring reads 1.x webhook, manual and imported rows as SELF_REPORTED, whatever tier they stored", () => {
    const row = (source: OutcomeEvent["source"], trust_tier: OutcomeEvent["trust_tier"]) => ({ source, trust_tier }) as OutcomeEvent;
    expect(outcomeTrustTier(row("webhook", "OBSERVED"))).toBe("SELF_REPORTED");
    expect(outcomeTrustTier(row("manual", "ATTESTED"))).toBe("SELF_REPORTED");
    expect(outcomeTrustTier(row("import", "OBSERVED"))).toBe("SELF_REPORTED");
    expect(outcomeTrustTier(row("toolhub", "ATTESTED"))).toBe("SELF_REPORTED");
    expect(outcomeTrustTier(row("toolhub", "OBSERVED"))).toBe("OBSERVED");
  });

  test("a legacy elevated tier cannot satisfy the score's observed evidence requirement", () => {
    const contract = outcomeContractSchema.parse({ outcomeContract: {
      version: 1, agentId: "default", title: "Fixture", description: "Qualification fixture",
      windowDefaults: { reportingWindowDays: 14, minObservedRatioForClaims: 1 },
      metrics: [{ metricId: "functional.fixture", category: "Functional", type: "avg", signal: "fixture.sample",
        description: "Same measured value from each producer", target: { level3: 0.7, level4: 0.8, level5: 0.9 },
        evidenceRules: { trustTierAtLeast: "OBSERVED" } }]
    } });
    const score = (source: OutcomeEvent["source"], trust_tier: OutcomeEvent["trust_tier"]) => {
      const event: OutcomeEvent = {
        outcome_event_id: "fixture-sample", ts: Date.now(), agent_id: "default", work_order_id: null,
        category: "Functional", metric_id: "fixture.sample", value: "1", unit: null, trust_tier, source, meta_json: "{}",
        prev_event_hash: "", event_hash: "fixture", signature: "", receipt_id: "", receipt: "", payload_sha256: ""
      };
      const { levelReached, metric } = computeMetric({ contract, metric: contract.outcomeContract.metrics[0]!, events: [event],
        llmTokens: 0, baselineMetricValue: null, blockedAudits: [] });
      return { levelReached, status: metric.status, value: metric.measuredValue, tiers: metric.trustCoverage };
    };
    const outcome = {
      webhook: score("webhook", "OBSERVED"), manual: score("manual", "ATTESTED"), import: score("import", "OBSERVED"),
      toolhub: score("toolhub", "OBSERVED")
    };
    expect(outcome.webhook).toEqual({ levelReached: 2, status: "UNKNOWN", value: 1,
      tiers: { observed: 0, attested: 0, selfReported: 1 } });
    expect(outcome.manual).toEqual(outcome.webhook);
    expect(outcome.import).toEqual(outcome.webhook);
    expect(outcome.toolhub).toEqual({ levelReached: 5, status: "SATISFIED", value: 1,
      tiers: { observed: 1, attested: 0, selfReported: 0 } });
    console.log("P0-18", JSON.stringify({ scoring: "outcome metric with fixed signal", outcome }));
  });

  test("Studio refuses anonymous bodies before reading them and authenticates signed bytes before JSON parsing", async () => {
    const dir = workspace();
    initIntegrationsConfig(dir);
    const token = "outcome-ingest-test";
    const studio = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: await freePort(), token, maxRequestBytes: 128 });
    const read = vi.spyOn(IncomingMessage.prototype, Symbol.asyncIterator);
    const parse = vi.spyOn(JSON, "parse");
    try {
      for (const path of ["/feedback/ingest", "/outcomes/ingest"]) {
        const url = studio.url + path;
        const oversized = JSON.stringify({ marker: "x".repeat(256) });
        const malformed = '{"marker":"unauthenticated"';
        read.mockClear();
        expect((await post(url, oversized, {})).status).toBe(401);
        expect((await post(url, malformed, {})).status).toBe(401);
        expect(read).not.toHaveBeenCalled();
        expect((await post(url, oversized, { "x-amc-admin-token": token })).status).toBe(413);
        expect(read).not.toHaveBeenCalled();
        const chunked = await fetch(url, { method: "POST", headers: { "x-amc-signature": "0".repeat(64) },
          body: new Blob([oversized]).stream(), duplex: "half" } as RequestInit);
        expect(chunked.status).toBe(413);
        await chunked.text();
        expect((await post(url, malformed, { "x-amc-signature": "0".repeat(64) })).status).toBe(401);
        expect(parse.mock.calls.some(([body]) => body === malformed || body === oversized)).toBe(false);
      }
    } finally {
      read.mockRestore();
      parse.mockRestore();
      await studio.close();
    }
  }, 60_000);

  test("Studio operator and webhook ingestion return and store SELF_REPORTED", async () => {
    const dir = workspace();
    initIntegrationsConfig(dir);
    const secret = String(getVaultSecret(dir, "integrations/ops-webhook"));
    const token = "outcome-ingest-trust-token";
    const studio = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: await freePort(), token });
    try {
      const operatorOutcome = await post(`${studio.url}/outcomes/ingest`,
        JSON.stringify({ agentId: "default", signalId: "operator.signal", category: "Functional", value: 1 }), { "x-amc-admin-token": token });
      const operatorFeedback = await post(`${studio.url}/feedback/ingest`, JSON.stringify({ agentId: "default", rating: 5 }), { "x-amc-admin-token": token });
      const webhookBody = JSON.stringify({ agentId: "default", signalId: "webhook.signal", category: "Functional", value: 1 });
      const webhookOutcome = await post(`${studio.url}/outcomes/ingest`, webhookBody,
        { "x-amc-signature": createHmac("sha256", secret).update(webhookBody, "utf8").digest("hex") });
      const feedbackBody = JSON.stringify({ agentId: "default", rating: 2 });
      const webhookFeedback = await post(`${studio.url}/feedback/ingest`, feedbackBody,
        { "x-amc-signature": createHmac("sha256", secret).update(feedbackBody, "utf8").digest("hex") });
      for (const [response, auth] of [[operatorOutcome, "session"], [operatorFeedback, "session"], [webhookOutcome, "webhook"], [webhookFeedback, "webhook"]] as const) {
        expect(response.status, JSON.stringify(response.json)).toBe(200);
        expect(response.json).toMatchObject({ trustTier: "SELF_REPORTED", auth });
      }
    } finally {
      await studio.close();
    }
    const rows = outcomeRows(dir);
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.trust_tier === "SELF_REPORTED")).toBe(true);
    expect(rows.find((row) => row.metric_id === "operator.signal")?.meta.attestation).toEqual({ kind: "self_attested" });
    expect(rows.find((row) => row.metric_id === "webhook.signal")?.meta.attestation).toEqual({ kind: "external_report" });
    expect(rows.filter((row) => row.metric_id === "feedback.rating").map((row) => (row.meta.attestation as { kind: string }).kind).sort())
      .toEqual(["external_report", "self_attested"]);
  }, 60_000);

  test("Studio truthguard validation by a signed-in person is SELF_REPORTED, never ATTESTED", async () => {
    const dir = workspace();
    initUsersConfig({ workspace: dir, username: "owner", password: "owner-test-pass" });
    const studio = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: await freePort(), token: "truthguard-trust-token" });
    try {
      const login = await fetch(`${studio.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "owner", password: "owner-test-pass", ...fixtureLogin(dir) }) });
      expect(login.status).toBe(200);
      const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      const output = { v: 1, answer: "The build passed.", claims: [], unknowns: [], nextActions: [] };
      // The route used to label this ATTESTED, which the provenance write guard refuses (a 500 for every non-agent role).
      const validated = await post(`${studio.url}/truthguard/validate`, JSON.stringify({ output }), { cookie });
      expect(validated.status, JSON.stringify(validated.json)).toBe(200);
      expect(validated.json.trustTier).toBe("SELF_REPORTED");
    } finally {
      await studio.close();
    }
  }, 60_000);
});
