import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";

import { initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { defaultGatewayConfig, saveGatewayConfig, signGatewayConfig } from "../src/gateway/config.js";
import { openLedger } from "../src/ledger/ledger.js";
import { createWorkOrder } from "../src/workorders/workorderEngine.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { buildToolBlastRadiusConsent, buildToolExecutedScope, hashToolBlastRadiusConsent, validateToolBlastRadiusConsent } from "../src/toolhub/blastRadiusConsent.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";

const DOC = "docs/source-reviews/GAP-1635-viper-consent-blast-radius.md";
const SOURCE_URL = "https://github.com/FunnyWolf/Viper";
const IMPLEMENTATION_FILES = [
  "src/toolhub/blastRadiusConsent.ts",
  "src/toolhub/toolhubServer.ts",
  "src/toolhub/toolhubReceipts.ts"
];

const roots: string[] = [];

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-gap1635-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "gap-1635-test-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" }); // AXR-01: ToolHub and hook control apply the runtime firewall as the native pipeline does; unsigned, it blocks every call.
  initActionPolicy(dir);
  initToolsConfig(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("GAP-1635 Viper consent blast-radius boundary", () => {
  test("documents the live source review and AMC/no-bloat relevance decision", () => {
    expect(existsSync(DOC)).toBe(true);
    const doc = readFileSync(DOC, "utf8");
    expect(doc).toContain("GAP-1635");
    expect(doc).toContain(SOURCE_URL);
    expect(doc).toContain("Enforce");
    expect(doc).toContain("Shield");
    expect(doc).toContain("Vault");
    expect(doc).toContain("Consent and blast-radius prompts");
    expect(doc).toContain("No Viper integration");
    expect(doc).toContain("metadata-only");
  });

  test("creates a generic high-impact ToolHub consent prompt before execution", () => {
    const workspace = newWorkspace();
    const service = new ToolHubService(workspace);
    const workOrder = createWorkOrder({
      workspace,
      agentId: "default",
      title: "Run scoped build command",
      description: "Validate high-impact tool consent context",
      riskTier: "high",
      requestedMode: "EXECUTE",
      allowedActionClasses: ["WRITE_HIGH"]
    }).workOrder;

    const intent = service.createIntent({
      initiator: "test-operator",
      agentId: "default",
      workOrderId: workOrder.workOrderId,
      toolName: "process.spawn",
      args: {
        binary: "node",
        argv: ["-v"],
        cwd: "./workspace"
      },
      requestedMode: "EXECUTE"
    });

    expect(intent.blastRadiusConsent).toBeDefined();
    expect(intent.blastRadiusConsent?.source).toBe("toolhub");
    expect(intent.blastRadiusConsent?.highImpact).toBe(true);
    expect(intent.blastRadiusConsent?.consentPrompt).toContain("process.spawn");
    expect(intent.blastRadiusConsent?.consentPrompt).toContain("WRITE_HIGH");
    expect(intent.blastRadiusConsent?.impactSummary.resources).toContain("cwd:./workspace");
    expect(intent.blastRadiusConsent?.impactSummary.irreversibleEffects.length).toBeGreaterThan(0);
    expect(intent.blastRadiusConsent?.reviewerDecision.status).toBe("pending");
    expect(intent.blastRadiusConsent?.metadataOnlyAccepted).toBe(false);
    expect(intent.approvalRequired).toBe(true);
  });

  test("binds reviewer decision and executed scope into signed ToolHub action evidence", async () => {
    const workspace = newWorkspace();
    mkdirSync(join(workspace, "workspace"), { recursive: true });
    const service = new ToolHubService(workspace);
    const workOrder = createWorkOrder({
      workspace,
      agentId: "default",
      title: "Run scoped build command",
      description: "Validate execution blast-radius receipt",
      riskTier: "high",
      requestedMode: "EXECUTE",
      allowedActionClasses: ["WRITE_HIGH"]
    }).workOrder;
    const intent = service.createIntent({
      initiator: "test-operator",
      agentId: "default",
      workOrderId: workOrder.workOrderId,
      toolName: "process.spawn",
      args: {
        binary: "node",
        argv: ["-v"],
        cwd: "./workspace"
      },
      requestedMode: "EXECUTE"
    });
    expect(intent.approvalId).toBeTruthy();

    decideApprovalForIntent({ reviewerAuthentication: "authenticated",
      workspace,
      approvalId: intent.approvalId!,
      decision: "APPROVED",
      mode: "EXECUTE",
      reason: "Reviewed command, cwd, and scope.",
      userId: "owner-a",
      username: "owner-a",
      userRoles: ["OWNER"]
    });
    decideApprovalForIntent({ reviewerAuthentication: "authenticated",
      workspace,
      approvalId: intent.approvalId!,
      decision: "APPROVED",
      mode: "EXECUTE",
      reason: "Second reviewer accepts scoped command.",
      userId: "owner-b",
      username: "owner-b",
      userRoles: ["OWNER"]
    });

    const execution = await service.executeIntent({
      intentId: intent.intentId,
      approvalId: intent.approvalId
    });

    expect(execution.allowed).toBe(true);
    expect(execution.blastRadiusReceipt).toBe(execution.actionReceipt);
    expect(execution.blastRadiusConsent?.reviewerDecision.status).toBe("approved");
    expect(execution.blastRadiusConsent?.reviewerDecision.approvalRequestId).toBe(intent.approvalId);
    expect(execution.blastRadiusConsent?.executedScope?.toolName).toBe("process.spawn");
    expect(execution.blastRadiusConsent?.executedScope?.resources).toContain("cwd:./workspace");
    expect(execution.blastRadiusConsent?.executedScope?.command).toBe("node -v");

    const ledger = openLedger(workspace);
    try {
      const actions = ledger
        .getEventsBetween(0, Date.now())
        .filter((event) => event.event_type === "tool_action");
      expect(actions.length).toBeGreaterThan(0);
      const payload = JSON.parse(actions[0]!.payload_inline ?? "{}") as Record<string, any>;
      const meta = JSON.parse(actions[0]!.meta_json) as Record<string, any>;
      expect(payload.blastRadiusConsent.consentPrompt).toContain("process.spawn");
      expect(payload.blastRadiusConsent.reviewerDecision.status).toBe("approved");
      expect(payload.blastRadiusConsent.executedScope.resources).toContain("cwd:./workspace");
      expect(meta.blastRadiusConsentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(meta.blastRadiusConsent.source).toBe("toolhub");
    } finally {
      ledger.close();
    }
  });

  test("fails closed when high-impact consent evidence is metadata-only or lacks executed scope", () => {
    const invalid = validateToolBlastRadiusConsent({
      source: "toolhub",
      intentId: "intent_metadata_only",
      agentId: "default",
      toolName: "process.spawn",
      actionClass: "WRITE_HIGH",
      requestedMode: "EXECUTE",
      effectiveMode: "EXECUTE",
      highImpact: true,
      consentPrompt: "approved",
      impactSummary: {
        resources: [],
        accounts: [],
        externalSystems: [],
        irreversibleEffects: [],
        dataClasses: []
      },
      reviewerDecision: {
        status: "approved",
        decidedBy: "metadata"
      },
      executedScope: null,
      metadataOnlyAccepted: true
    });

    expect(invalid.ok).toBe(false);
    expect(invalid.reasons).toEqual(
      expect.arrayContaining([
        "metadata-only consent evidence is not accepted",
        "impact resources missing",
        "irreversible effects missing for high-impact execution",
        "executed scope missing for high-impact execution"
      ])
    );
  });

  test("does not add a source-specific Viper adapter, runtime, or copied red-team subsystem", () => {
    const combined = IMPLEMENTATION_FILES.map((file) => readFileSync(file, "utf8")).join("\n");
    expect(combined).not.toMatch(/FunnyWolf|viperrtp|metasploit|cobalt\s*strike|post-exploitation/i);
    expect(combined).not.toMatch(/\bviper\b/i);
  });
});

describe("what the ToolHub reviewer and the receipt can distinguish", () => {
  const request = { intentId: "request", agentId: "worker", toolName: "process.spawn",
    args: { binary: "node", argv: ["--version"], cwd: "./workspace" },
    actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", approvalRequired: true } as const;

  test("a simple existing consent and its scope retain their receipt hashes", () => {
    expect(hashToolBlastRadiusConsent(buildToolBlastRadiusConsent(request)))
      .toBe("9ccd2ee4bf6c7ecc1a28e426161b9c833f7cd3f83d0b7cc95711eda2cf2cc345");
    expect(hashToolBlastRadiusConsent(buildToolBlastRadiusConsent({ ...request, executedScope: buildToolExecutedScope(request) })))
      .toBe("1414a1bb3e3a1ee09ea026018747a1d7db4adb08535872723e5d35f02f08b158");
  });

  test("the receipt keeps individual words, including repeats, empty words and spaces", () => {
    const words = ["one", "", "one", "a b", " ", "two\nlines", "a\\b"];
    const command = (argv: string[]) => buildToolExecutedScope({ ...request, args: { binary: "node", argv } }).command;
    expect(command(words)).toBe(String.raw`node one "" one "a b" " " "two\nlines" "a\\b"`);
    expect(command(["a", "b"])).not.toBe(command(["a b"]));
    expect(command(["a", "a"])).not.toBe(command(["a"]));
    expect(command([""])).not.toBe(command([]));
  });

  test("records the actual Git words supplied by ToolHub, even when it fills a default", () => {
    const scope = (toolName: string, args: Record<string, unknown>) =>
      buildToolExecutedScope({ toolName, args, actionClass: "WRITE_HIGH", effectiveMode: "EXECUTE" });
    expect(scope("git.status", {}).command).toBe("git status --porcelain");
    expect(scope("git.commit", {}).command).toBe('git commit -m "amc commit"');
    expect(scope("git.commit", { message: "two  spaces" }).command).toBe('git commit -m "two  spaces"');
    expect(scope("git.push", { args: ["one", "two", "", "two"] }).command).toBe('git push one two "" two');
    expect(scope("process.spawn", { binary: "node", argv: ["--api-key", "fixture-private-value"] }).command).toBeNull();
    expect(scope("git.push", { args: ["-u", "origin", "main"] }).command).toBe("git push -u origin main");
    expect(scope("process.spawn", { binary: "node", argv: ["--clientSecret", "fixture-private"] }).command).toBeNull();
    expect(() => scope("git.commit", { args: [[]] })).not.toThrow();
    expect(scope("git.commit", { args: [[]] }).command).toBeNull();
  });

  test("the scope keeps exact resources and the prompt makes separators and hidden characters visible", () => {
    const cwd = "inner, binary: demo \u202e\n ";
    const call = { ...request, args: { binary: "node", cwd, argv: ["private phrase"] } };
    const consent = buildToolBlastRadiusConsent(call);
    expect(consent.impactSummary.resources).toEqual([`cwd:${cwd}`, "binary:node"]);
    expect(buildToolExecutedScope(call).resources).toEqual(consent.impactSummary.resources);
    expect(consent.consentPrompt).toContain(String.raw`"cwd:inner, binary: demo \u202e\n ", binary:node`);
    expect(consent.consentPrompt).not.toContain("private phrase");
    expect(consent.consentPrompt).not.toMatch(/[\n\u202e]/u);
  });
});

test("a simulation protects both copies of a private command and hashes the stored consent", async () => {
  const workspace = newWorkspace();
  const service = new ToolHubService(workspace);
  const fake = "sk-" + "fictionalFixtureOnly123";
  const config = defaultGatewayConfig();
  config.redaction.jsonPathsDenylist.push("$.args.message");
  saveGatewayConfig(workspace, config);
  signGatewayConfig(workspace);
  const privateValues = [fake, "fixture-password", "short-fixture", "private-env-only", "label-is-private"];
  const cases = [
    { toolName: "git.commit", args: { message: "review " + fake } },
    { toolName: "git.commit", args: { message: "label-is-private" } },
    { toolName: "git.push", args: { args: ["https://fixture:fixture-password@example.invalid/repo"] } },
    { toolName: "process.spawn", args: { binary: "node", argv: ["--clientSecret", "short-fixture"] } },
    { toolName: "process.spawn", args: { binary: "node", argv: ["--version"], env: { EXAMPLE: "private-env-only" } } }
  ];
  try {
    for (const item of cases) {
      const intent = service.createIntent({ ...item, initiator: "privacy-fixture", agentId: "default", requestedMode: "SIMULATE" });
      const result = await service.executeIntent({ intentId: intent.intentId });
      expect(result.allowed).toBe(true);
      expect(result.effectiveMode).toBe("SIMULATE");
      const ledger = openLedger(workspace);
      try {
        const action = ledger.getEventsBetween(0, Date.now()).find(row => row.event_type === "tool_action" &&
          JSON.parse(row.meta_json).intentId === intent.intentId);
        expect(action).toBeDefined();
        const payload = JSON.parse(action!.payload_inline ?? "{}");
        const metadata = JSON.parse(action!.meta_json);
        for (const value of privateValues) {
          expect.soft(action!.payload_inline).not.toContain(value);
          expect.soft(action!.meta_json).not.toContain(value);
        }
        const resultRow = ledger.getEventsBetween(0, Date.now()).find(row => row.event_type === "tool_result" &&
          JSON.parse(row.meta_json).intentId === intent.intentId);
        expect(resultRow).toBeDefined();
        for (const value of privateValues) {
          expect.soft(resultRow!.payload_inline).not.toContain(value);
          expect.soft(resultRow!.meta_json).not.toContain(value);
        }
        expect.soft(metadata.bodyRedacted).toBe(true);
        expect.soft(metadata.blastRadiusConsent).toEqual(payload.blastRadiusConsent);
        expect.soft(metadata.blastRadiusConsentHash).toBe(hashToolBlastRadiusConsent(payload.blastRadiusConsent));
        expect.soft(payload.blastRadiusConsentHash).toBe(metadata.blastRadiusConsentHash);
      } finally { ledger.close(); }
    }
  } finally { service.close(); }
});

test("Studio hides private command copies on simulation and later reads, while keeping a safe preview", async () => {
  const workspace = newWorkspace();
  const gateway = defaultGatewayConfig();
  gateway.redaction.jsonPathsDenylist.push("$.args.message");
  saveGatewayConfig(workspace, gateway);
  signGatewayConfig(workspace);
  const agentId = "default";
  const lease = (scopes: string) => issueLeaseForCli({ workspace, agentId, scopes, ttl: "30m", routes: "/openai",
    models: "*", rpm: 100, tpm: 100_000, maxCostUsdPerDay: null }).token;
  const reader = lease("toolhub:intent"), writer = lease("toolhub:intent,toolhub:execute");
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
  const post = async (route: string, body: object) => {
    const response = await fetch(api.url + "/toolhub/" + route, { method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": writer }, body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return await response.json();
  };
  try {
    for (const { toolName, args, hidden } of [
      { toolName: "git.commit", args: { message: "unpublished-fixture-title" }, hidden: "unpublished-fixture-title" },
      { toolName: "process.spawn", args: { binary: "node", argv: ["--clientSecret", "fictional-option"] }, hidden: "fictional-option" },
      { toolName: "process.spawn", args: { binary: "node", argv: ["--version"] }, hidden: null }
    ]) {
      const intent = await post("intent", { agentId, requestedMode: "SIMULATE", toolName, args });
      const response = await post("execute", { intentId: intent.intentId });
      expect(response).toMatchObject({ allowed: true, effectiveMode: "SIMULATE" });
      const saved = await fetch(api.url + "/toolhub/executions/" + response.executionId, { headers: { "x-amc-lease": reader } });
      expect(saved.status).toBe(200);
      const record = await saved.json();
      expect(record.result).toEqual(response.result);
      if (hidden) {
        for (const view of [intent, response, record]) expect.soft(JSON.stringify(view)).not.toContain(hidden);
        expect.soft(response.result).toMatchObject({ redacted: true, code: 0 });
      } else {
        expect(response.result.stdout).toContain("SIMULATE node --version");
        expect(response.blastRadiusConsent.executedScope.command).toBe("node --version");
      }
    }
  } finally { await api.close(); }
});
