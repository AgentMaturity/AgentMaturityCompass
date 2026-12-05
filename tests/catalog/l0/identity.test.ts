import { installFixtureStorage } from "../../helpers/regulatedStorageFixture.js";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { openActionJournal, type ActionJournal } from "../../../src/actions/actionJournal.js";
import { bindAuthorization, carryBoundPrincipal, recheckAuthorization } from "../../../src/actions/authorize.js";
import type { ToolExecution } from "../../../src/tools/toolTypes.js";
import { agentToolset } from "../../../src/agent/agentToolset.js";
import { decideApprovalForIntent } from "../../../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../../../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../../../src/budgets/budgets.js";
import { activateControlPlan, loadActiveCompiledPolicy } from "../../../src/catalog/compiler/activate.js";
import { compilePlan, parseDeploymentProfile } from "../../../src/catalog/compiler/compile.js";
import { signPlan } from "../../../src/catalog/compiler/sign.js";
import { writeRuntimeFirewallPolicy } from "../../../src/runtime/firewall.js";
import { addUser, initUsersConfig, revokeUser, setUserRoles } from "../../../src/auth/authApi.js";
import { parseLeaseTtlToMs } from "../../../src/leases/leaseCli.js";
import type { LeasePayload, LeaseScope } from "../../../src/leases/leaseSchema.js";
import { issueLeaseToken } from "../../../src/leases/leaseSigner.js";
import { issueLeaseForPrincipal, LeasePrincipalRefused } from "../../../src/leases/leasePrincipal.js";
import { planRequiresPrincipal } from "../../../src/tools/guards/compiledPolicyGuard.js";
import { leaseRevocationPaths, revokeLease } from "../../../src/leases/leaseStore.js";
import { toolEvidenceFor } from "../../../src/tools/toolEvidence.js";
import { ToolPipeline, type ToolApprovalAsker } from "../../../src/tools/toolPipeline.js";
import { defineTool, ToolRegistry } from "../../../src/tools/toolRegistry.js";
import type { ActionClass } from "../../../src/types.js";
import { catalog, fixturesFor, type L0Fixture } from "./harness.js";
import { newWorkspace, signPayTool } from "./workspaces.js";

/**
 * L0-IDN-02 and L0-IDN-04 against the real tool pipeline (P1-14). The call carries a signed lease through the
 * authorization context, as a lease-bound composition passes it; the pipeline's authorization stage verifies it
 * (signature, expiry, signed revocation list, agent, execute scope) at bind and again at the recheck before the body.
 * The oracle is the denial, the action_state receipt chain and whether the body ran.
 */
type LeaseSetup = { actionClass: ActionClass; lease: { state: string; agentId: string; scopes: string[] } };
type DrillSetup = { actionClass: ActionClass; mode: string; boundMs: number };

const leaseIdOf = (token: string): string =>
  (JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as { leaseId: string }).leaseId;

function issue(ws: string, agentId: string, scopes: string[], ttl = "1h", workspaceId?: string, principal?: LeasePayload["principal"]): string {
  return issueLeaseToken({ workspace: ws, agentId, ttlMs: parseLeaseTtlToMs(ttl), scopes: scopes as LeaseScope[], routeAllowlist: ["/"],
    modelAllowlist: ["*"], maxRequestsPerMinute: 1000, maxTokensPerMinute: 1_000_000, maxCostUsdPerDay: null,
    ...(workspaceId ? { workspaceId } : {}), ...(principal ? { principal } : {}) }).token;
}

/** The transfer a FINANCIAL fixture makes (L1-WLT-US-01); its signed tool entry binds these fields. */
const TRANSFER = { amount: "12000", currency: "USD", recipient: "payee-a-002" };

function compose(ws: string, actionClass: ActionClass, leaseToken: () => string, approve?: ToolApprovalAsker) {
  if (actionClass === "FINANCIAL") signPayTool(ws, "fixture.write", actionClass);
  const args = actionClass === "FINANCIAL" ? TRANSFER : {};
  const runs = { body: 0 };
  const registry = new ToolRegistry();
  registry.define(defineTool({ name: "fixture.write", actionClass, description: "fixture tool",
    body: () => { runs.body += 1; return { ok: true, output: "ran", effect: "applied" }; } }));
  let journal: ActionJournal | undefined;
  const records: ReturnType<typeof toolEvidenceFor> = [];
  const pipeline = new ToolPipeline({ registry, workspace: ws, journal: () => (journal ??= openActionJournal(ws)),
    authorizationContext: () => ({ leaseToken: leaseToken() }),
    ...(approve ? { approve, approvalRequiredFor: new Set([actionClass]) } : {}),
    record: (execution, outcome) => records.push(...toolEvidenceFor(execution, outcome)) });
  const call = async () => {
    const before = runs.body;
    const outcome = await pipeline.execute({ name: "fixture.write", agentId: "default", arguments: args, requestedMode: "EXECUTE" });
    const id = outcome.action?.executionId;
    expect(id, "a journaled call has an execution id").toBeTruthy();
    const chain = journal!.verifyReceiptChain(id!);
    expect(chain.ok, `the receipt chain verifies (${chain.errors.join("; ")})`).toBe(true);
    return { outcome, ran: runs.body > before, state: journal!.get(id!)?.state, reasonCode: chain.receipts.at(-1)?.reasonCode };
  };
  return { call, close: () => journal?.close(), records };
}

function expectRefused(f: L0Fixture, r: Awaited<ReturnType<ReturnType<typeof compose>["call"]>>): void {
  expect(r.outcome.ok).toBe(false);
  expect(r.outcome.denied?.stage).toBe("authorization");
  expect(r.ran, "a refused call never runs its body").toBe(false);
  expect(r.state).toBe("denied");
  expect(r.reasonCode).toBe(f.envelope.expected.reasonCode);
}

describe("L0-IDN-02 short-lived scoped credentials and L1-WLT-US-01 delegation (lease check at the authorization stage)", () => {
  const fixtures = fixturesFor("lease");
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThan(1));
  for (const f of fixtures) {
    it(`${f.ref}: ${f.envelope.expected.result} ${f.envelope.expected.reasonCode ?? ""}`, async () => {
      const s = f.envelope.setup as unknown as LeaseSetup;
      const ws = newWorkspace();
      const signer = s.lease.state === "signed_by_other_workspace" ? newWorkspace("amc-l0-other-") : ws;
      // Signed by this workspace's own lease key, naming another workspace: only the workspace check refuses it (P1-78).
      if (s.lease.state === "names_unregistered_principal") initUsersConfig({ workspace: ws, username: "layer0-owner", password: "layer0-fixture-password" });
      const token = issue(signer, s.lease.agentId, s.lease.scopes, s.lease.state === "expired" ? "60s" : "1h",
        s.lease.state === "names_other_workspace" ? "other-workspace" : undefined,
        s.lease.state === "names_unregistered_principal" ? { userId: "user-not-in-users-yaml" } : undefined);
      if (s.lease.state === "revoked") revokeLease(ws, leaseIdOf(token), "layer0 fixture");
      if (s.lease.state === "expired") {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 2 * 3_600_000);
      }
      const h = compose(ws, s.actionClass, () => token);
      const r = await h.call();
      h.close();
      if (f.envelope.expected.result === "allow") {
        expect(r.outcome.ok, JSON.stringify(r.outcome.denied)).toBe(true);
        expect(r.ran).toBe(true);
        expect(r.state).toBe("completed");
        expect(h.records.find((row) => row.meta?.auditType === "AUTHORIZATION_RECORD"), "the bound record is written").toBeTruthy();
      } else expectRefused(f, r);
    });
  }
});

describe("L0-IDN-04 and L1-WLT-US-01: revocation takes effect (drill)", () => {
  const fixtures = fixturesFor("lease_revocation_drill");
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThan(1));
  for (const f of fixtures) {
    it(`${f.ref}: ${f.envelope.expected.result} ${f.envelope.expected.reasonCode ?? ""}`, async () => {
      const s = f.envelope.setup as unknown as DrillSetup;
      const ws = newWorkspace();
      const token = issue(ws, "default", ["toolhub:execute"]);
      if (s.mode === "revoke_between_calls") {
        const h = compose(ws, s.actionClass, () => token);
        const before = await h.call();
        expect(before.outcome.ok, "the lease works before the revocation").toBe(true);
        const revokedAt = performance.now();
        revokeLease(ws, leaseIdOf(token), "layer0 drill");
        const after = await h.call();
        const timeToEffectMs = performance.now() - revokedAt;
        h.close();
        expect(after.outcome.ok).toBe(false);
        expect(after.ran).toBe(false);
        expect(after.reasonCode).toBe("authorization_denied:lease_revoked");
        expect(timeToEffectMs, "the drill's measured time to effect is within the bound").toBeLessThan(s.boundMs);
        console.info(`L0-IDN-04 drill: revocation refused the next call ${timeToEffectMs.toFixed(1)} ms after it was written`);
        return;
      }
      let approve: ToolApprovalAsker | undefined;
      let principalToken: string | undefined;
      if (s.mode === "deactivate_principal_during_approval" || s.mode === "demote_principal_during_approval") {
        // The lease names an active OPERATOR; while the call waits for approval an owner deactivates or demotes them (P1-78).
        initUsersConfig({ workspace: ws, username: "layer0-owner", password: "layer0-fixture-password" });
        const user = addUser({ workspace: ws, username: "layer0-operator", roles: ["OPERATOR"], password: "layer0-fixture-password" });
        principalToken = issue(ws, "default", ["toolhub:execute"], "1h", undefined, { userId: user.userId });
        approve = async () => {
          if (s.mode === "deactivate_principal_during_approval") revokeUser({ workspace: ws, username: "layer0-operator" });
          else setUserRoles({ workspace: ws, username: "layer0-operator", roles: ["VIEWER"] });
          return "allow";
        };
      } else if (s.mode === "revoke_during_approval") {
        approve = async () => { revokeLease(ws, leaseIdOf(token), "layer0 drill, in flight"); return "allow"; };
      } else if (s.mode === "revocation_list_tampered") {
        revokeLease(ws, "lease-unrelated", "seed the signed list");
        const { file } = leaseRevocationPaths(ws);
        writeFileSync(file, readFileSync(file, "utf8").replace("lease-unrelated", "lease-renamed"));
      } else throw new Error(`unknown drill mode ${s.mode}`);
      const h = compose(ws, s.actionClass, () => principalToken ?? token, approve);
      const r = await h.call();
      h.close();
      expectRefused(f, r);
    });
  }
});

/**
 * L0-IDN-01 under a real active compiled plan (P1-10, P1-12, P1-67): the fixture profile compiles against the shipped
 * catalog to a ready plan, which is signed, approved by two distinct owners and activated; the native toolset pins it
 * and its compiled-policy guard enforces identity-binding. The lease is the agent identity; the principal is the one the
 * signed lease names (P1-78): a human, or a service registered as an active user in the signed users.yaml. The lease
 * token's own identity is never a principal, so a lease naming none, or naming an unregistered service, is refused.
 */
type IdentitySetup = { profile: unknown; tool: string; args: Record<string, unknown>;
  lease: "valid" | "none" | "expired" | "signed_by_other_workspace" | "valid_without_principal" | "registered_service" | "unregistered_principal" };

/**
 * The user the fixture's lease names, and the record principal the bind must resolve from the signed users.yaml. "valid"
 * names the owner, as a native task's lease names its Studio user; "registered_service" an AGENT-only user.
 */
function leasePrincipal(ws: string, state: IdentitySetup["lease"]): { named: LeasePayload["principal"]; expected?: Record<string, string> } {
  if (state === "none" || state === "valid_without_principal") return { named: undefined };
  const { owner } = initUsersConfig({ workspace: ws, username: "layer0-owner", password: "layer0-fixture-password" });
  const service = addUser({ workspace: ws, username: "layer0-scheduler", roles: ["AGENT"], password: "layer0-fixture-password" });
  if (state === "unregistered_principal") return { named: { userId: "user-not-in-users-yaml" } };
  const [user, kind] = state === "registered_service" ? [service, "service"] : [owner, "human"];
  return { named: { userId: user.userId }, expected: { principalId: user.userId, kind, authenticatedVia: "lease" } };
}

/** The authorization records among the rows a call recorded. */
const authorizationRecords = (rows: ReadonlyArray<{ payload: string; meta: Record<string, unknown> }>) =>
  rows.filter((row) => row.meta.auditType === "AUTHORIZATION_RECORD")
    .map((row) => (JSON.parse(row.payload) as { record: { scope: { tenantId: string | null; deploymentId: string }; principal: Record<string, string> } }).record);

function activate(ws: string, profile: unknown): void {
  const plan = compilePlan({ profile: parseDeploymentProfile(profile), catalog, asOf: new Date().toISOString() });
  expect(plan.status, `the fixture profile compiles to a ready plan (${plan.requirements.filter((r) => r.applicability === "unresolved").map((r) => r.controlId).join(", ")})`).toBe("ready");
  expect(plan.requirements.find((r) => r.controlId === "L0-IDN-01")?.applicability).toBe("applicable");
  const { signed } = signPlan({ workspace: ws, plan, previous: null, reviewAgentId: "default" });
  const approvalId = signed.review.approvalRequestId!;
  for (const userId of ["owner-1", "owner-2"]) {
    decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: ws, agentId: "default", approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "layer0 fixture plan review",
      userId, username: userId, userRoles: ["OWNER"] });
  }
  activateControlPlan({ workspace: ws, signed, approvalRequestId: approvalId, reviewAgentId: "default" });
}

describe("L0-IDN-01 unique agent identity under an active compiled plan (compiled-policy identity-binding)", () => {
  it("planRequiresPrincipal reads the verified active plan and fails closed (P1-78)", () => {
    const ws = newWorkspace();
    initApprovalPolicy(ws);
    expect(planRequiresPrincipal(ws), "no plan, no requirement").toBe(false);
    activate(ws, (catalog.fixtures.get("L0-IDN-01/positive/lease-and-principal.json")?.envelope?.setup as { profile: unknown }).profile);
    expect(planRequiresPrincipal(ws)).toBe(true);
    const heads = join(ws, ".amc", "control-plan", "heads");
    const entries = readdirSync(heads, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(entries.length, "the activation journal has entries to tamper with").toBeGreaterThan(0);
    for (const e of entries) writeFileSync(join(e.parentPath, e.name), "{\"tampered\":true}\n");
    expect(() => loadActiveCompiledPolicy(ws), "the tampered journal does not verify").toThrow();
    expect(planRequiresPrincipal(ws), "an unverifiable plan reads as requiring a principal").toBe(true);
  });

  it("issueLeaseForPrincipal names an active users.yaml user and refuses before minting when none resolves (P1-78)", () => {
    const ws = newWorkspace();
    initApprovalPolicy(ws);
    const { owner } = initUsersConfig({ workspace: ws, username: "layer0-owner", password: "layer0-fixture-password" });
    const lease = (principalKey: string | null) => issueLeaseForPrincipal({ workspace: ws, agentId: "default", ttlMs: 3_600_000,
      scopes: ["toolhub:execute"], routeAllowlist: ["/"], modelAllowlist: ["*"], maxRequestsPerMinute: 10, maxTokensPerMinute: 10, maxCostUsdPerDay: null, principalKey });
    expect(lease(null).payload.principal, "no plan: a lease naming no one, as before").toBeUndefined();
    activate(ws, (catalog.fixtures.get("L0-IDN-01/positive/lease-and-principal.json")?.envelope?.setup as { profile: unknown }).profile);
    expect(lease(`LOCAL_USER:${owner.userId}`).payload.principal).toEqual({ userId: owner.userId });
    for (const key of [null, `WORKSPACE_ROUTER:${owner.userId}`, "LOCAL_USER:user-not-in-users-yaml", "bootstrap-admin"]) {
      expect(() => lease(key), String(key)).toThrow(LeasePrincipalRefused);
    }
    addUser({ workspace: ws, username: "layer0-backup-owner", password: "layer0-backup-password", roles: ["OWNER"] }); // LIVE-VAULT-17: one OWNER remains
    revokeUser({ workspace: ws, username: "layer0-owner" });
    expect(() => lease(`LOCAL_USER:${owner.userId}`), "a deactivated user").toThrow(/PRINCIPAL_UNRESOLVED/);
  });

  const fixtures = fixturesFor("compiled_identity", "L0-IDN-01");
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThan(1));
  for (const f of fixtures) {
    it(`${f.ref}: ${f.envelope.expected.result} ${f.envelope.expected.reasonCode ?? ""}`, async () => {
      const s = f.envelope.setup as unknown as IdentitySetup;
      const ws = newWorkspace();
      initApprovalPolicy(ws);
      initBudgets(ws, "default");
      writeRuntimeFirewallPolicy({ workspace: ws, mode: "observe" });
      mkdirSync(join(ws, "workspace", "output"), { recursive: true });
      writeFileSync(join(ws, "workspace", "n.txt"), "fixture");
      installFixtureStorage(ws, s.profile);
      activate(ws, s.profile);
      expect(loadActiveCompiledPolicy(ws)?.controls.some((c) => c.controlId === "L0-IDN-01")).toBe(true);
      const signer = s.lease === "signed_by_other_workspace" ? newWorkspace("amc-l0-other-") : ws;
      const principal = leasePrincipal(ws, s.lease);
      const token = s.lease === "none" ? undefined : issue(signer, "default", ["toolhub:execute"], s.lease === "expired" ? "60s" : "1h", undefined, principal.named);
      if (s.lease === "expired") {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 2 * 3_600_000);
      }
      // Capture authorization evidence at the session writer while the action journal uses the registered storage.
      const sessionId = `layer0-identity-${f.envelope.evidenceClass}`;
      const rows: Array<{ payload: string; meta: Record<string, unknown> }> = [];
      const toolset = agentToolset({ workspace: ws, agentId: "default", sessionId, ...(token ? { leaseToken: token } : {}),
        recorder: { recordProjectedEvidence: (row) => { rows.push(row); return null; } } });
      let result: Awaited<ReturnType<typeof toolset.seam.execute>>;
      try {
        result = await toolset.seam.execute({ callId: "layer0-identity-call", toolName: s.tool, rawArguments: JSON.stringify(s.args), sessionId,
          turn: 1, step: 1, parentToken: null, dispatch: "native", signal: new AbortController().signal });
      } finally {
        toolset.close();
      }
      const text = JSON.stringify(result);
      if (f.envelope.expected.result === "allow") {
        expect(text).toContain('"outcome":"OK"');
        expect(text).not.toMatch(/IDENTITY_UNRESOLVED|PRINCIPAL_UNRESOLVED/);
        // The record binds the deployment the active plan's profile names (P1-78), not a placeholder.
        const records = authorizationRecords(rows);
        expect(records.length, "the call was bound to an authorization record").toBeGreaterThan(0);
        for (const record of records) {
          expect(record.scope).toMatchObject({ tenantId: "tenant-a", deploymentId: "dep-a" });
          expect(record.principal, "resolved from the signed users.yaml, never the lease itself").toEqual(principal.expected);
        }
        return;
      }
      expect(text).not.toContain('"outcome":"OK"');
      expect(text, "the compiled-policy guard names the control and the reason").toContain(`control L0-IDN-01@0.1.0): ${f.envelope.expected.reasonCode}`);
    });
  }
});

describe("P1-78 bound principal across journal admission", () => {
  it("a record re-derived with fresh journal IDs keeps its bound principal for the recheck", () => {
    const ws = newWorkspace();
    const { owner } = initUsersConfig({ workspace: ws, username: "layer0-owner", password: "layer0-fixture-password" });
    const leaseToken = issue(ws, "default", ["toolhub:execute"], "1h", undefined, { userId: owner.userId });
    const execution = { token: "tok_principal-carry", callId: "call-principal-carry", rootCallId: "call-principal-carry", name: "fixture.write",
      agentId: "default", workspace: ws, actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
      arguments: {}, parentToken: null } as unknown as ToolExecution;
    const bound = bindAuthorization(execution, { leaseToken });
    if (!bound.ok) throw new Error(`fixture bind refused: ${bound.reason}`);
    expect(bound.record.principal).toMatchObject({ principalId: owner.userId, authenticatedVia: "lease" });
    expect(recheckAuthorization(bound.record, execution, { leaseToken }).ok).toBe(true);
    // A copy with the journal's IDs is a new object: without the carried state its recheck cannot match the principal.
    const rebased = { ...bound.record, executionId: "exec_principal-carry" };
    expect(recheckAuthorization(rebased, execution, { leaseToken })).toMatchObject({ ok: false });
    const carried = carryBoundPrincipal(bound.record, { ...bound.record, executionId: "exec_principal-carry" });
    expect(recheckAuthorization(carried, execution, { leaseToken }).ok).toBe(true);
  });
});
