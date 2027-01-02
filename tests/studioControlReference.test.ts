import { describe, expect, test } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";

const spec = generateFullOpenApiSpec();
const ajv = new Ajv2020({ strict: false, validateFormats: false });
function route(path: string, method = "get", status = "200") {
  const operation = spec.paths[path]?.[method] as OpenApiOperation | undefined;
  expect(operation, method + " " + path).toBeDefined();
  expect(operation!.responses).toHaveProperty(status);
  for (const security of operation!.security ?? []) {
    for (const key of Object.keys(security)) expect(spec.components.securitySchemes).toHaveProperty(key);
  }
  return operation!;
}

function payload(row: OpenApiOperation, format = "application/json") {
  const content = row.requestBody!.content as Record<string, { schema: object }>;
  return ajv.compile(content[format]!.schema);
}

describe("unversioned Studio and host operations", () => {
  test("keeps report readers separate from issuers and files separate from approval IDs", () => {
    const issue = route("/assurance/cert/issue", "post");
    expect(issue["x-amc-roles"]).toEqual(["OPERATOR", "OWNER"]);
    const certificate = payload(issue);
    expect(certificate({})).toBe(false);
    expect(certificate({ runId: "run-42", outFile: "review.amccert" })).toBe(true);
    expect(route("/assurance/runs/{runId}").responses).toHaveProperty("404");
    expect(payload(route("/assurance/waiver/request", "post"))({ reason: " " })).toBe(false);
    expect(route("/passport/policy")["x-amc-roles"]).not.toContain("APPROVER");
    expect(route("/passport/badge").security).toContainEqual({ agentToken: [] });
    expect(route("/passport/export", "post").responses).toHaveProperty("202");
    expect(route("/passport/verify", "post").responses).toHaveProperty("422");
    expect(payload(route("/passport/verify", "post"))({ approvalRequestId: "approval" })).toBe(false);
    const verify = payload(route("/passport/verify", "post"));
    expect(verify({ data: "" })).toBe(false);
    expect(verify({ file: "passport.amcpass" })).toBe(true);
    expect(verify({ data: "AA==" })).toBe(true);
  });

  test("documents pinned benchmark registries, imports and both halves of publication", () => {
    const entry = payload(route("/bench/registry/add", "post"));
    const registry = { id: "example", base: "file", type: "file", pinnedRegistryFingerprint: "d".repeat(64) };
    expect(entry(registry)).toBe(true);
    expect(entry({ ...registry, pinnedRegistryFingerprint: "short" })).toBe(false);
    expect(entry({ replaceAll: true, config: { benchRegistries: { registries: [registry] } } })).toBe(true);
    const publish = payload(route("/bench/publish", "post"));
    const fields = { registryDir: "local", registryKeyPath: "key", file: "sample.amcbench" };
    expect(publish(fields)).toBe(false);
    expect(publish({ ...fields, explicitOwnerAck: true })).toBe(true);
    expect(publish({ execute: true })).toBe(false);
    expect(publish({ execute: true, approvalRequestId: "approval" })).toBe(true);
    expect(payload(route("/bench/import", "post"))({ registryId: "example" })).toBe(false);
    expect(route("/benchmarks/ingest", "post")["x-amc-roles"]).toContain("AUDITOR");
    expect(route("/bench/registry/browse").parameters).toContainEqual(expect.objectContaining({ name: "registryId", required: true }));
  });

  test("separates registry approvals, receipt checks and audited maintenance", () => {
    const install = route("/plugins/install", "post");
    expect(install["x-amc-roles"]).toEqual(["OWNER"]);
    expect(payload(install)({ registryId: "default" })).toBe(false);
    expect(payload(install)({ registryId: "default", pluginRef: "sample@1" })).toBe(true);
    expect(payload(route("/plugins/execute", "post"))({ requestId: "r" })).toBe(false);
    expect(route("/plugins/execute", "post").responses).toHaveProperty("409");
    expect(route("/plugins/registry/browse").parameters).toContainEqual(expect.objectContaining({ name: "id", required: true }));
    expect(route("/ops/backup/status")["x-amc-roles"]).toEqual(["OPERATOR", "OWNER"]);
    expect(route("/ops/retention/run", "post").requestBody?.required).toBe(false);
    expect(route("/budgets")["x-amc-roles"]).not.toContain("APPROVER");
    expect(payload(route("/integrations/dispatch", "post"))({ eventName: "event" })).toBe(false);
    expect(payload(route("/integrations/verify-receipt", "post"))({ eventId: "event" })).toBe(true);
    expect(payload(route("/federation/import", "post"))({ out: "demo.amcfed" })).toBe(false);
    expect(route("/advisories/{advisoryId}/ack", "post")["x-amc-roles"]).toContain("OPERATOR");
  });

  test("distinguishes recorded outcomes from independently verified evidence", () => {
    const feedback = route("/feedback/ingest", "post");
    expect(feedback.security).toEqual(expect.arrayContaining([{ eventSignature: [] }, { sessionCookie: [] }]));
    expect(payload(feedback)({ agentId: "demo", rating: 5 })).toBe(true);
    expect(payload(feedback)({ agentId: "demo", rating: 6 })).toBe(false);
    const outcome = route("/outcomes/ingest", "post");
    expect(payload(outcome)({ agentId: "demo", signalId: "review", category: "Functional", value: false })).toBe(true);
    expect(outcome.responses!["200"]).toHaveProperty(["content", "application/json", "schema", "properties", "trustTier", "const"], "SELF_REPORTED");
    const csv = payload(route("/value/import/csv", "post"));
    const item = { csv: "ts,value", kpiId: "retention" };
    expect(csv(item)).toBe(true);
    expect(csv({ ...item, attest: false })).toBe(false);
    const contract = payload(route("/value/contracts/apply", "post"));
    expect(contract({})).toBe(false);
    expect(contract({ type: "support-agent", deployment: "single" })).toBe(true);
    expect(contract({ contract: {} })).toBe(true);
    expect(route("/value/snapshot/latest").responses).toHaveProperty("404");
    expect(route("/value/report")["x-amc-roles"]).not.toContain("APPROVER");
    expect(route("/forecast/scheduler/run-now", "post").responses).toHaveProperty("423");
    expect(route("/forecast/policy/apply", "post")["x-amc-roles"]).toEqual(["OWNER"]);
  });

  test("covers organization membership, reports and separate plan and attestation roles", () => {
    const group = payload(route("/org/nodes", "post"));
    expect(group({ id: "legal", name: "Legal", type: "TEAM" })).toBe(true);
    expect(group({ id: "legal", name: "Legal" })).toBe(false);
    const join = payload(route("/org/assign", "post"));
    expect(join({ agentId: "a", nodeId: "n", weight: 0 })).toBe(false);
    expect(join({ agentId: "a", nodeId: "n" })).toBe(true);
    expect(payload(route("/org/runs", "post", "201"))({ roles: ["REV_QA_LEAD"] })).toBe(true);
    expect(route("/org/scorecards/latest").responses).toHaveProperty("404");
    expect(route("/org/nodes/{nodeId}/scorecard").parameters).toContainEqual(expect.objectContaining({ name: "compareTo" }));
    for (const target of ["/agents/{agentId}", "/org/nodes/{nodeId}"]) {
      expect(route(target + "/transform/plan", "post")["x-amc-roles"]).toEqual(["OPERATOR", "OWNER"]);
      const attest = route(target + "/transform/attest", "post");
      expect(attest["x-amc-roles"]).toEqual(["AUDITOR", "OWNER"]);
      expect(payload(attest)({ taskId: "task-1" })).toBe(false);
      expect(payload(attest)({ taskId: "task-1", statement: "Checked." })).toBe(true);
    }
  });

  test("keeps experiments and proposed changes distinct from approval and execution", () => {
    const create = payload(route("/experiments/create", "post"));
    expect(create({ name: "check" })).toBe(false);
    expect(create({ name: "check", casebookId: "review" })).toBe(true);
    expect(payload(route("/experiments/{experimentId}/gate", "post"))({ policyPath: "policy.yaml" })).toBe(true);
    expect(payload(route("/experiments/{experimentId}/candidate", "post"))({ config: "current" })).toBe(false);
    expect(route("/experiments/optimizers/{selector}").parameters).toContainEqual(expect.objectContaining({ name: "selector", required: true }));
    expect(route("/mechanic/gap").responses).toHaveProperty("404");
    expect(route("/mechanic/plan/diff", "post")["x-amc-roles"]).toContain("VIEWER");
    expect(route("/mechanic/plan/create", "post")["x-amc-roles"]).toContain("OPERATOR");
    const execute = route("/mechanic/plan/execute", "post");
    expect(execute["x-amc-roles"]).toEqual(["OWNER"]);
    expect(execute.responses).toHaveProperty("423");
    expect(payload(execute)({})).toBe(false);
    expect(payload(execute)({ planId: "change-71" })).toBe(true);
    expect(route("/mechanic/simulate", "post").requestBody?.required).toBe(false);
  });

  test("requires named reviewers and describes the same bounded selections for requests and reports", () => {
    const request = route("/audit/requests/create", "post", "201");
    expect(request.security).toEqual([{ sessionCookie: [] }]);
    expect(request["x-amc-roles"]).toEqual(["AUDITOR"]);
    const create = payload(request);
    const choice = { requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"] };
    expect(create(choice)).toBe(true);
    expect(create({ items: [{ kind: "PROOF", id: "inc_0123456789abcdef" }], scopeType: "AGENT", scopeId: "support" })).toBe(true);
    for (const invalid of [{}, { items: [] }, { ...choice, items: choice.requestedItems }, { ...choice, scopeType: "AGENT" },
      { ...choice, scopeId: "support" }, { ...choice, user: "other" }, { items: ["proof:inc_abc"] },
      { items: ["control:ONE", "control:ONE"] }, { items: Array.from({ length: 41 }, (_, i) => "control:c" + i) }])
      expect(create(invalid)).toBe(false);
    expect(route("/audit/requests/{requestId}/approve", "post").security).toEqual([{ sessionCookie: [] }]);
    const save = payload(route("/audit/requests/{requestId}/fulfill", "post"));
    expect(save({})).toBe(true);
    expect(save({ outFile: "outside.amcaudit" })).toBe(false);
    expect(save({ outFile: ".amc/audit/binders/exports/workspace/workspace/selected.amcaudit" })).toBe(true);
    const full = route("/audit/binder/export", "post");
    expect(full.responses).toHaveProperty("202");
    expect(payload(full)({ requestId: "req_01" })).toBe(false);
    expect(payload(full)({ approvalRequestId: "apr_01", scopeType: "WORKSPACE" })).toBe(false);
    expect(payload(full)({ approvalRequestId: "apr_01" })).toBe(true);
    expect(route("/audit/binders/{binderId}/verify").responses).toHaveProperty("422");
  });

  test("distinguishes template providers, read access and workspace proof files", () => {
    const built = route("/prompt/pack/build", "post").responses!["200"];
    const properties = ["content", "application/json", "schema", "properties"];
    expect(built).toHaveProperty([...properties, "pack", "properties", "packId", "type"], "string");
    expect(built).not.toHaveProperty([...properties, "packId"]);
    const show = route("/prompt/pack/show");
    expect(show["x-amc-roles"]).not.toContain("APPROVER");
    expect(show.parameters).toEqual(expect.arrayContaining([expect.objectContaining({
      name: "provider", schema: expect.objectContaining({ enum: ["openai", "anthropic", "gemini", "xai", "openrouter", "generic"] })
    })]));
    expect(route("/cgx/policy")["x-amc-roles"]).toContain("APPROVER");
    expect(route("/cgx/verify")["x-amc-roles"]).not.toContain("APPROVER");
    const prove = payload(route("/transparency/merkle/prove", "post"));
    expect(prove({ entryHash: "a".repeat(64) })).toBe(true);
    expect(prove({ entryHash: "no record" })).toBe(false);
    expect(payload(route("/transparency/merkle/verify-proof", "post"))({})).toBe(false);
    const validate = route("/standard/validate", "post");
    expect(validate.responses).toHaveProperty("422");
    expect(payload(validate)({ schemaId: "sample" })).toBe(false);
    expect(payload(validate)({ schemaId: "sample", file: "incoming.json" })).toBe(true);
    expect(payload(route("/canon/apply", "post"))({})).toBe(false);
    expect(route("/trust/status").security).toContainEqual({ sessionCookie: [] });
  });

  test("describes temporary pairing and validation without promising command execution", () => {
    const pair = route("/pair/create", "post");
    expect(pair["x-amc-roles"]).toEqual(["OPERATOR", "OWNER"]);
    expect(pair.description).toMatch(/owner/i);
    const claim = route("/pair/claim", "post");
    expect(claim.security).toEqual([]);
    expect(payload(claim)({})).toBe(false);
    expect(payload(route("/pair/redeem", "post"))({ code: "example" })).toBe(true);
    const valid = payload(route("/cli/validate", "post"));
    expect(valid({ command: "help", args: { all: "true" } })).toBe(true);
    expect(valid({ command: "help", args: { all: true } })).toBe(false);
    expect(valid({ command: "help", timeout: 0 })).toBe(false);
    expect(valid({ command: " " })).toBe(false);
    const batch = payload(route("/cli/batch", "post"));
    expect(batch({ commands: Array.from({ length: 21 }, () => ({ command: "help" })) })).toBe(false);
    expect(route("/cli/exec", "post").responses).toHaveProperty("422");
    expect(route("/agents/{agentId}/full-score", "post").responses).toHaveProperty("404");
    expect(route("/events/org").responses).toHaveProperty("503");
  });

  test("publishes the choice, authority and binding needed to approve", () => {
    const old = route("/approvals/{id}/approve", "post");
    const canonical = route("/approvals/requests/{id}/decide", "post");
    for (const entry of [old, canonical]) {
      expect(entry.parameters?.some(p => p.name === "x-amc-native-intent" && p.required)).toBe(true);
      expect(entry["x-amc-roles"]?.slice().sort()).toEqual(["APPROVER", "AUDITOR", "OWNER"]);
      const choose = payload(entry);
      expect(choose({ reason: "Review later" })).toBe(false);
      expect(choose({ decision: "APPROVE_SIMULATE", mode: "EXECUTE" })).toBe(false);
      expect(choose({ decision: "DENY" })).toBe(true);
      const request = { decision: "APPROVE_SIMULATE", esign: { meaning: "reviewed",
        statementSha256: "b".repeat(64), password: "fixture" } };
      expect(choose(request)).toBe(false);
      expect(choose({ ...request, expectedRequestDigestSha256: "d".repeat(64) })).toBe(true);
    }
    expect(payload(old)({ mode: "SIMULATE" })).toBe(true);
    expect(payload(canonical)({ mode: "SIMULATE" })).toBe(false);
    expect(payload(route("/approvals/{id}/deny", "post"))({ decision: "APPROVE_EXECUTE" })).toBe(false);
    expect(route("/approvals/{id}").description).toMatch(/expir/i);
  });

  test("a shared token cannot change a console account", () => {
    for (const action of ["add", "roles", "revoke", "password"]) {
      const entry = route("/users/" + action, "post");
      expect(entry.security).toEqual([{ sessionCookie: [] }]);
      expect(entry["x-amc-roles"]).toEqual(["OWNER"]);
      expect(payload(entry)({})).toBe(false);
    }
  });

  test("everybody can say that they read a notice about an account, and only a person can", () => {
    const entry = route("/users/notices/read", "post");
    expect(entry.security).toEqual([{ sessionCookie: [] }]);
    expect(entry["x-amc-roles"]?.slice().sort()).toEqual(["APPROVER", "AUDITOR", "OPERATOR", "OWNER", "VIEWER"]);
    const says = payload(entry);
    expect([{}, { seen: [1] }, { seen: ["1"] }, { seen: [1], username: "me" }].map(body => says(body))).toEqual([false, true, false, false]);
  });

  test("distinguishes a preview, owner-only application and a scoped self-check", () => {
    const preview = route("/agents/{agentId}/targets/whatif", "post");
    const apply = route("/agents/{agentId}/targets/apply", "post");
    expect(preview["x-amc-roles"]).toContain("VIEWER");
    expect(apply["x-amc-roles"]).toEqual(["OWNER"]);
    expect(payload(apply)({ mapping: { trial: 6 } })).toBe(false);
    expect(payload(preview)({ mapping: { trial: 3 } })).toBe(true);
    const bank = payload(route("/diagnostic/bank/apply", "post"));
    expect(bank({ bank: {} })).toBe(false);
    const self = route("/diagnostic/self-run", "post");
    expect(self.security).toEqual([{ leaseToken: [] }]);
    expect(self.description).toContain("diagnostic:self-run");
    expect(self.requestBody).toBeUndefined();
    expect(route("/diagnostic/auto-answer").responses).toHaveProperty("404");
    expect(route("/runs/{runId}/report.md").responses?.["200"]).toMatchObject({ content: { "text/markdown": {} } });
  });

  test("does not confuse agent permission, a human session and a tool lease", () => {
    const intent = route("/toolhub/intent", "post");
    expect(intent.security).toEqual([{ leaseToken: [] }]);
    expect(intent.description).toContain("toolhub:intent");
    expect(payload(intent)({ args: {} })).toBe(false);
    expect(payload(intent)({ toolName: "read", requestedMode: "SIMULATE" })).toBe(true);
    const execute = route("/toolhub/execute", "post");
    expect(payload(execute)({ approvalId: "approved" })).toBe(false);
    expect(payload(execute)({ intentId: "reviewed" })).toBe(true);
    expect(route("/agent/approvals/{id}/status").description).toContain("toolhub:execute");
    expect(route("/verify/receipt", "post").security).not.toContainEqual({ sessionCookie: [] });
    expect(payload(route("/governor/check", "post"))({ actionClass: "UNKNOWN" })).toBe(false);
  });

  test("describes unresolved outcomes, independent prompt approval and both hosted trace sessions", () => {
    const execute = route("/toolhub/execute", "post");
    const reply = execute.responses?.["200"] as { content: Record<string, { schema: object }> };
    const accepts = ajv.compile(reply.content["application/json"]!.schema);
    const pending = {
      executionId: "one", agentId: "default", allowed: true, effectiveMode: "EXECUTE", reasons: [],
      result: { outcomeUnknown: true }, action: { executionId: "one", state: "outcome_unknown", evidenceComplete: false }
    };
    expect(accepts(pending)).toBe(true);
    expect(accepts({ ...pending, action: { executionId: "one", state: "completed", evidenceComplete: false } })).toBe(true);
    expect(accepts({ ...pending, action: { ...pending.action, state: "made_up" } })).toBe(false);
    expect(accepts({ ...pending, action: { state: "completed" } })).toBe(false);
    expect(execute.description).toContain("action.evidenceComplete");
    expect(execute.description).toContain("result.outcomeUnknown");
    for (const path of ["/trace-investigation", "/trace-metrics"]) {
      expect(route(path).description).toContain("matching live host and workspace sessions");
      expect(route(path).description).toContain("workspace membership");
    }
    expect(route("/prompt-stages", "post").description).toMatch(/independent.*approval/i);
    expect(route("/prompt-stages", "post").description).toContain("workspace-wide");
  });

  test("uses the stage and review inputs accepted by the browser controls", () => {
    const read = route("/prompt-stages");
    expect(read.security).toEqual([{ sessionCookie: [] }]);
    expect(read.parameters?.filter(p => p.required).map(p => p.name)).toEqual(["agent", "project"]);
    expect(read.responses?.["200"]).toMatchObject({ content: { "text/html": {} } });
    const change = route("/prompt-stages", "post");
    expect(change.parameters?.filter(p => p.in === "header" && p.required).map(p => p.name))
      .toEqual(["x-amc-native-intent", "x-amc-native-csrf", "Origin"]);
    const submit = payload(change);
    const transition = { action: "apply", target: "draft", expected: null };
    expect(submit(transition)).toBe(false);
    expect(submit({ ...transition, subject: "4".repeat(64) })).toBe(true);
    expect(submit({ action: "stream", event: "4".repeat(64), prompt: "Hello", maxTokens: 513 })).toBe(false);
    const label = payload(route("/trace-reviews", "post"));
    const vote = { id: "0".repeat(64), rubric: "1".repeat(64), sequence: 0 };
    expect(label({ ...vote, action: { action: "recuse" } })).toBe(false);
    expect(label({ ...vote, action: { action: "label", label: { kind: "abstain" } } })).toBe(true);
    const draft = payload(route("/trace-reviews/drafts", "post", "201"));
    const caseInput = { source: { agentId: "a", projectId: "p", leaseId: "l", eventId: "e" },
      dataset: "set", expectedHead: "a".repeat(64), prompt: "Review the answer", reviewers: ["r1", "r2"] };
    expect(draft(caseInput)).toBe(true);
    expect(draft({ ...caseInput, reviewers: ["r1"] })).toBe(false);
    const tryPrompt = payload(route("/trace-playground", "post"));
    expect(tryPrompt({ baseline: "", candidate: "Hello", variables: {} })).toBe(true);
    expect(tryPrompt({ baseline: "", candidate: "Hello", variables: { value: 123 } })).toBe(false);
  });

  test("names the browser correlation cookie and distinguishes the legacy compact exchange", () => {
    const base = "/host/api/auth/";
    expect(route(base + "oidc/{providerId}/login", "get", "302").description).toContain("amc_oidc_state");
    expect(route(base + "oidc/{providerId}/callback", "get", "302").security).toEqual([{ oidcState: [] }]);
    expect(spec.components.securitySchemes?.oidcState).toMatchObject({ in: "cookie", name: "amc_oidc_state" });
    for (const [path, method, status] of [["login", "get", "302"], ["metadata", "get", "200"], ["acs", "post", "302"]] as const) {
      const saml = route(base + "saml/{providerId}/" + path, method, status);
      expect(saml.summary).toMatch(/legacy/i);
      expect(saml.description).toMatch(/signed JSON/);
      expect(saml.description).toMatch(/XML/);
    }
  });

  test("distinguishes enrollment, an ordinary challenge and a completed pairing", () => {
    for (const path of ["/auth/owner-check", "/host/api/owner-check"]) {
      const response = route(path).responses?.["200"] as { content: Record<string, { schema: object }> };
      const view = ajv.compile(response.content["application/json"]!.schema);
      expect(view(null)).toBe(false);
      expect(view({})).toBe(true);
      expect(view({ step: "different" })).toBe(false);
      expect(view({ step: "code", username: "member" })).toBe(true);
      expect(view({ step: "enroll", username: "member" })).toBe(false);
      expect(view({ step: "enroll", username: "member", manualKey: "sample", qr: ["01"], recoveryCodes: Array(8).fill("example") })).toBe(true);
    }
    const pair = route("/pair/claim", "post");
    expect(pair.description).toContain("amc_pairing");
    expect(pair.description).toContain("/auth/login");
    expect(payload(route("/users/roles", "post"))({ username: "me", roles: [] })).toBe(false);
    expect(payload(route("/host/api/users/add", "post", "201"))({ username: "me", password: "1234567" })).toBe(false);
    expect(route("/runs/{runId}/report.md").description).toMatch(/regulated.*lease/i);
    const archive = route("/host/api/workspaces/delete", "post");
    expect(archive.responses).toHaveProperty("409");
    expect(archive.description).toMatch(/verify/i);
  });

  test("separates an owner challenge from a Studio or host session", () => {
    for (const base of ["", "/host/api"]) {
      const path = base ? base + "/owner-check" : "/auth/owner-check";
      const login = route(base + "/auth/login", "post");
      expect(login.security).toEqual([]);
      expect(login.responses).toHaveProperty("202");
      expect(payload(login)({ username: "example" })).toBe(false);
      const check = route(path, "post");
      expect(check.security).toEqual([{ ownerChallenge: [] }]);
      expect(payload(check)({ oneTimeCode: "example" })).toBe(true);
      expect(payload(check)({})).toBe(false);
      expect(route(base + "/auth/me").security).not.toContainEqual({ ownerChallenge: [] });
      route(path);
    }
  });

  test("distinguishes identity callbacks, host members and host administrators", () => {
    const host = "/host/api";
    const oidc = route(host + "/auth/oidc/{providerId}/callback", "get", "302");
    expect(oidc.parameters?.filter(p => p.required).map(p => p.name)).toEqual(["providerId", "code", "state"]);
    const saml = route(host + "/auth/saml/{providerId}/acs", "post", "302");
    expect(payload(saml, "application/x-www-form-urlencoded")({ SAMLResponse: "example" })).toBe(false);
    expect(route(host + "/workspaces").security).toEqual([{ identityCookie: [] }, { legacyHostCookie: [] }]);
    expect(route(host + "/workspaces", "post", "201")).toMatchObject({ "x-amc-host-admin": true });
    expect(route(host + "/workspaces/{workspaceId}/open", "get", "302").responses).toHaveProperty("403");
    const grant = route(host + "/memberships/grant", "post");
    expect(grant).toMatchObject({ "x-amc-host-admin": true });
    const allow = payload(grant);
    expect(allow({ username: "member", workspaceId: "trial", role: "VIEWER" })).toBe(true);
    expect(allow({ username: "member", workspaceId: "trial", role: "HOST_ADMIN" })).toBe(false);
  });
});
