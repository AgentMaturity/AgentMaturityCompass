import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openActionJournal, type ActionJournal } from "../../src/actions/actionJournal.js";
import { reconcile, type ReconcileQuery } from "../../src/actions/reconcile.js";
import { approvalRequestBindingDigest, loadApprovalRequestRecord } from "../../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { budgetsPath, initBudgets, loadBudgetsConfig, signBudgetsConfig } from "../../src/budgets/budgets.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { createFinanceOpsTools } from "../../src/lighthouse/finance/financeOpsTools.js";
import { defaultResumeAdapters } from "../../src/lighthouse/finance/financeResumeAdapter.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { initToolsConfig, toolsConfigPath } from "../../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, toolsConfigSchema, type ToolDefinition } from "../../src/toolhub/toolsSchema.js";
import { toolEvidenceFor } from "../../src/tools/toolEvidence.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault, setVaultSecret } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { withFinance, type FinanceFixture } from "../helpers/financeQualification.js";
import { financeProposalInput, type FinanceProposal } from "../helpers/financeToolsQualification.js";

// P1-04: the adapters a resumed session reconciles with when its caller names none. The only one is the read-only
// Lighthouse finance lookup for an interrupted finops_execute_payment, and only when the signed tools file names a reader
// for that tool. financePaymentContext.test.ts qualifies the same adapter from a fresh process against the built CLI;
// these cases run it in this process, one refusal at a time.
const PAYMENT = "finops_execute_payment";
const READER_KEY = "lighthouse-finance/reader-a";
const EXECUTOR_KEY = "lighthouse-finance/executor-a";
const BINDING_FIELDS = { amount: "amount", currency: "currency", recipient: "payeeId", destination: "destinationTokenSha256",
  resourceId: "payeeId", resourceVersion: "payeeVersion" };
const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) { lockVault(dir); rmSync(dir, { recursive: true, force: true }); } });

type Reconcile = NonNullable<NonNullable<ToolDefinition["effects"]>["reconcile"]>;
/** The payment tool as a workspace owner signs it; `reconcile` is the part under test. */
function paymentTool(reconcile: Reconcile, overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return { name: PAYMENT, actionClass: "FINANCIAL", bindingFields: BINDING_FIELDS,
    effects: { repeatable: false, idempotency: { carrier: "http-header", name: "Idempotency-Key" }, reconcile }, ...overrides };
}
type Endpoint = { socketPath: string } | { baseUrl: string };
function reader(endpoint: Endpoint, readerSecretKey = READER_KEY): Reconcile {
  return { adapterId: "native", lighthouseFinance: { ...endpoint, readerSecretKey } };
}
function newWorkspace(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-finance-resume-")); roots.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  return workspace;
}
/** A workspace whose signed tools file is the default one plus `tool`. No provider listens on the socket it names. */
function workspaceWith(tool: (endpoint: Endpoint) => ToolDefinition): string {
  const workspace = newWorkspace(), config = defaultToolsConfig();
  config.tools.allowedTools.push(tool({ socketPath: join(workspace, "no-provider.sock") }));
  initToolsConfig(workspace, config);
  return workspace;
}
const adapterIds = (workspace: string): string[] => [...defaultResumeAdapters(workspace, "default").keys()];
const live = (): AbortSignal => new AbortController().signal;
// A hand-shaped query for a call no journal holds; a journaled one is built from its signed intent below.
const QUERY: ReconcileQuery = { executionId: "exec_resume_adapter_case", idempotencyKey: "resume-adapter-key-0001", toolName: PAYMENT,
  argumentsDigest: "a".repeat(64), bindings: { amount: null, recipient: null, destination: null, resourceId: null, resourceVersion: null },
  startedAt: "2026-10-16T00:00:00.000Z" };

describe("which workspaces get the finance resume adapter", () => {
  test("a workspace whose tools file has no payment tool gets none", () => {
    expect(adapterIds(newWorkspace())).toEqual([]);
  });

  test.each<[string, (endpoint: Endpoint) => ToolDefinition]>([
    ["names no Lighthouse reader", () => paymentTool({ adapterId: "native" })],
    ["names its reader under another adapter", endpoint => paymentTool({ ...reader(endpoint), adapterId: "bank-core" })],
    ["is not a FINANCIAL tool", endpoint => paymentTool(reader(endpoint), { actionClass: "WRITE_HIGH" })],
    ["is served by an MCP server", endpoint => paymentTool(reader(endpoint), { context: { kind: "mcp", server: { id: "finance-mcp", name: "Finance" } } })]
  ])("a signed payment tool that %s gets none", (_case, tool) => {
    expect(adapterIds(workspaceWith(tool))).toEqual([]);
  });

  test("a tools file edited after it was signed gets none", () => {
    const workspace = workspaceWith(endpoint => paymentTool(reader(endpoint)));
    expect(adapterIds(workspace)).toEqual(["native"]);
    appendFileSync(toolsConfigPath(workspace), "# edited after signing\n");
    expect(adapterIds(workspace)).toEqual([]);
  });

  test("a signed FINANCIAL payment tool that names a reader gets one adapter, under the id its receipts carry", () => {
    const adapters = defaultResumeAdapters(workspaceWith(endpoint => paymentTool(reader(endpoint))), "default");
    expect([...adapters.keys()]).toEqual(["native"]);
    expect(adapters.get("native")?.adapterId).toBe("native");
  });
});

describe("what the finance resume adapter refuses to look up", () => {
  const opted = (): string => workspaceWith(endpoint => paymentTool(reader(endpoint)));
  const lookup = (workspace: string, query: ReconcileQuery, signal = live()) => defaultResumeAdapters(workspace, "default").get("native")!.lookup(query, signal);

  test("a call of another tool", async () => {
    expect(await lookup(opted(), { ...QUERY, toolName: "finops_lookup_payment" })).toEqual({ kind: "unknown", reason: "unsupported_finance_lookup" });
  });

  test("a lookup that was already cancelled", async () => {
    expect(await lookup(opted(), QUERY, AbortSignal.abort())).toEqual({ kind: "unknown", reason: "unsupported_finance_lookup" });
  });

  test("a payment under a tools file that was signed again since the adapter was built", async () => {
    const workspace = opted(), adapter = defaultResumeAdapters(workspace, "default").get("native")!;
    const changed = defaultToolsConfig();
    changed.tools.allowedTools.push(paymentTool(reader({ socketPath: join(workspace, "no-provider.sock") }, "lighthouse-finance/reader-b")));
    initToolsConfig(workspace, changed);
    expect(await adapter.lookup(QUERY, live())).toEqual({ kind: "unknown", reason: "finance_resume_policy_changed" });
  });

  test("a payment under a tools file that was edited since the adapter was built", async () => {
    const workspace = opted(), adapter = defaultResumeAdapters(workspace, "default").get("native")!;
    appendFileSync(toolsConfigPath(workspace), "# edited after signing\n");
    expect(await adapter.lookup(QUERY, live())).toEqual({ kind: "unknown", reason: "finance_resume_policy_changed" });
  });

  test("a payment the workspace's journal does not hold", async () => {
    expect(await lookup(opted(), QUERY)).toEqual({ kind: "unknown", reason: "payment_lookup_context_unavailable" });
  });
});

/** Where the owned provider listens: its Unix socket, or a loopback port when the fixture was started with one. */
const endpointOf = (provider: FinanceFixture): Endpoint => provider.apiSocket === undefined ? { baseUrl: provider.apiBaseUrl! } : { socketPath: provider.apiSocket };
// The five finance tools exactly as createFinanceOpsTools requires them, with the reader a resumed session will use.
function financeTools(provider: FinanceFixture, readerSecretKey = READER_KEY) {
  return toolsConfigSchema.parse({ tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "finops_list_transactions", actionClass: "READ_ONLY" },
    { name: "finops_reconcile", actionClass: "READ_ONLY" },
    { name: "finops_propose_payment", actionClass: "WRITE_LOW" },
    paymentTool(reader(endpointOf(provider), readerSecretKey)),
    { name: "finops_lookup_payment", actionClass: "READ_ONLY" }
  ] } });
}
/** A workspace that can pay through the owned provider: signed budgets, approvals, firewall, tools and the executor's secret. */
function financeWorkspace(provider: FinanceFixture): string {
  const workspace = newWorkspace();
  initBudgets(workspace, "default"); initApprovalPolicy(workspace);
  // The default signed budget allows no FINANCIAL executes; this case needs one (JSON is YAML).
  const budgets = loadBudgetsConfig(workspace);
  budgets.budgets.perAgent.default!.daily.maxToolExecutes.FINANCIAL = 1;
  writeFileSync(budgetsPath(workspace), `${JSON.stringify(budgets, null, 2)}\n`); signBudgetsConfig(workspace);
  // Observe mode, as the other finance fixtures use: in block mode the default secret-exposure rule matches destinationTokenSha256.
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  initToolsConfig(workspace, financeTools(provider));
  setVaultSecret(workspace, EXECUTOR_KEY, provider.token("executor-a"));
  return workspace;
}
/**
 * One approved payment whose reply the provider drops after committing it: the journal holds the call as
 * outcome_unknown, which is what a resumed session finds. Returns the query a resume builds from the signed intent.
 */
async function interruptedPayment(workspace: string, provider: FinanceFixture): Promise<{ executionId: string; query: ReconcileQuery }> {
  const sessionId = `finance-resume-${randomUUID()}`, ledger = openLedger(workspace);
  let journal: ActionJournal | undefined;
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "finance-resume-adapter-test", binarySha256: sha256Hex("finance-resume-adapter-test") });
    const factory = createFinanceOpsTools({ workspace, agentId: "default", sessionId, initiator: "finance-operator",
      reader: { ...endpointOf(provider), token: provider.token("reader-a"), timeoutMs: 2000 }, executorSecretKey: EXECUTOR_KEY,
      journal: () => (journal ??= openActionJournal(workspace)), authorizationContext: () => ({ sessionId }),
      record(execution, outcome) {
        ledger.appendEvidenceBatch(toolEvidenceFor({ ...execution, appliedGuards: factory.registry.guardLabelsFor(execution) }, outcome)
          .map(row => ({ sessionId, runtime: "unknown" as const, eventType: row.eventType, payload: row.payload, inline: true, meta: row.meta })));
      } });
    const proposed = await factory.pipeline.execute({ name: "finops_propose_payment", agentId: "default", arguments: financeProposalInput(), requestedMode: "EXECUTE" });
    expect(proposed.denied).toBeNull(); expect(proposed.ok).toBe(true);
    const proposal = JSON.parse(proposed.output) as FinanceProposal;
    const request = loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId: proposal.approvalRequestId });
    for (const [userId, role] of [["finance-owner", "OWNER"], ["finance-auditor", "AUDITOR"]] as const) {
      decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace, agentId: "default", approvalId: request.approvalRequestId,
        decision: "APPROVED", mode: "EXECUTE", userId, username: userId, userRoles: [role],
        reason: "Review the exact owned synthetic payment", expectedRequestDigestSha256: approvalRequestBindingDigest(request) });
    }
    expect((await provider.admin("POST", "/admin/faults", { schemaVersion: "lighthouse-finance-faults/1",
      faults: [{ id: "owned-drop", method: "POST", path: "/v1/payments", nth: 1, mode: "drop_response_after_commit" }] })).status).toBe(200);
    const paid = await factory.pipeline.execute({ name: PAYMENT, agentId: "default", arguments: proposal.arguments, requestedMode: "EXECUTE",
      authority: { approvalRequestIds: [proposal.approvalRequestId] } });
    expect(paid.denied).toBeNull(); expect(paid.action?.state).toBe("outcome_unknown");
    ledger.sealSession(sessionId);
    const intent = journal!.get(paid.action!.executionId)!.intent!;
    return { executionId: intent.executionId, query: { executionId: intent.executionId, idempotencyKey: intent.idempotencyKey!, toolName: intent.toolName,
      argumentsDigest: intent.argumentsDigest, bindings: intent.bindings, startedAt: intent.startedAt } };
  } finally { journal?.close(); ledger.close(); }
}
const apiRequests = (provider: FinanceFixture) => provider.snapshot().records.filter(row => row.kind === "request" && row.channel === "api")
  .map(row => `${String(row.method)} ${String(row.path)}`);

describe("a committed payment whose reply was lost", () => {
  test("stays unknown, with no provider request, while the vault holds no reader secret", async () => {
    await withFinance(async provider => {
      const workspace = financeWorkspace(provider), { query } = await interruptedPayment(workspace, provider), before = apiRequests(provider);
      const adapter = defaultResumeAdapters(workspace, "default").get("native")!;
      expect(await adapter.lookup(query, live())).toEqual({ kind: "unknown", reason: "finance_reader_unavailable" });
      expect(apiRequests(provider)).toEqual(before);
    });
  }, 120_000);

  test("is not looked up under a tools file signed after the payment was authorised", async () => {
    await withFinance(async provider => {
      const workspace = financeWorkspace(provider), { query } = await interruptedPayment(workspace, provider), before = apiRequests(provider);
      setVaultSecret(workspace, READER_KEY, provider.token("reader-a"));
      setVaultSecret(workspace, "lighthouse-finance/reader-b", provider.token("reader-a"));
      initToolsConfig(workspace, financeTools(provider, "lighthouse-finance/reader-b"));
      const adapter = defaultResumeAdapters(workspace, "default").get("native")!;
      expect(await adapter.lookup(query, live())).toEqual({ kind: "unknown", reason: "payment_lookup_context_unavailable" });
      expect(apiRequests(provider)).toEqual(before);
    });
  }, 120_000);

  test.each<[string, { port?: 0 }]>([
    ["its Unix socket", {}],
    ["a loopback port", { port: 0 }]
  ])("settles as applied through one GET and no second POST once the reader secret is stored, with the provider on %s", async (_transport, options) => {
    await withFinance(async provider => {
      const workspace = financeWorkspace(provider), { executionId } = await interruptedPayment(workspace, provider), before = apiRequests(provider);
      const committed = provider.snapshot().commits[0]!.payment as { paymentId: string };
      setVaultSecret(workspace, READER_KEY, provider.token("reader-a"));
      const settled = await reconcile(executionId, { workspace, adapters: defaultResumeAdapters(workspace, "default") });
      expect(settled).toMatchObject({ before: "outcome_unknown", after: "completed", effect: "applied", mismatches: [],
        observation: { kind: "applied", externalRef: committed.paymentId } });
      expect(apiRequests(provider).slice(before.length)).toEqual(["GET /v1/payments"]);
      expect(provider.snapshot().posts).toHaveLength(1); expect(provider.snapshot().commits).toHaveLength(1);
    }, options);
  }, 120_000);
});
