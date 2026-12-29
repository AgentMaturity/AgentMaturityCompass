import { createRequire } from "node:module";
import { Ajv } from "ajv";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import { describe, expect, test } from "vitest";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { STATIONS } from "../src/domains/stations.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER } from "../src/studio/nativeAdmission.js";

const paths = generateFullOpenApiSpec().paths;
const addFormats: import("ajv-formats").FormatsPlugin = createRequire(import.meta.url)("ajv-formats");
const ajv = new Ajv({ strict: false });
addFormats(ajv);

function operation(path: string, method = "post", status = "200") {
  const fullPath = "/api/v1" + path;
  const row = paths[fullPath]?.[method] as OpenApiOperation | undefined;
  expect(row, method + " " + path).toBeDefined();
  const effective = resolveApiRolePolicy(fullPath.replace(/\{[^}]+\}/g, "sample"), method.toUpperCase());
  expect(row!["x-amc-roles"]).toEqual(effective.roles);
  for (const code of [status, "401", "403"]) expect(row!.responses).toHaveProperty(code);
  return row!;
}

function body(path: string, status?: string) {
  const row = operation(path, "post", status);
  const content = row.requestBody?.content as Record<string, { schema: object }>;
  return ajv.compile(content["application/json"]!.schema);
}

describe("published Studio operations", () => {
  test("the first drift rules require a signed-in owner and accept only the local preview and its exact digest", () => {
    const path = "/policy/drift/init";
    const row = operation(path);
    expect(row.security).toEqual([{ sessionCookie: [] }]);
    expect(row.parameters?.filter(p => p.required).map(p => p.name)).toEqual([NATIVE_INTENT_HEADER, NATIVE_CSRF_HEADER, "Origin"]);
    expect(row.responses).toHaveProperty("409");
    expect(row.responses).toHaveProperty("201");
    const accepts = body(path);
    const valid = { preset: "local-score-v1" };
    expect(accepts(valid)).toBe(true);
    expect(accepts({ ...valid, approve: "a".repeat(64) })).toBe(true);
    for (const invalid of [{}, { preset: "other" }, { ...valid, approve: true }, { ...valid, channels: [] }])
      expect(accepts(invalid)).toBe(false);
    for (const url of ["/api/v1/policy/drift/init", "/api/v1/drift/alerts/init"])
      expect(resolveApiRolePolicy(url, "POST").roles).toEqual(["OWNER"]);
  });

  test("the switch for the working rules takes a set and the digest of the changes the owner saw, and nothing else", () => {
    const path = "/policy/working-rules", row = operation(path);
    expect(row.security).toEqual([{ sessionCookie: [] }]);
    expect(row.parameters?.filter(p => p.required).map(p => p.name)).toEqual([NATIVE_INTENT_HEADER, NATIVE_CSRF_HEADER, "Origin"]);
    for (const status of ["201", "409", "423"]) expect(row.responses).toHaveProperty(status);
    const accepts = body(path);
    for (const set of ["working", "previous"]) expect([accepts({ set }), accepts({ set, approve: "a".repeat(64) })]).toEqual([true, true]);
    for (const invalid of [{}, { set: "all" }, { set: "working", approve: true }, { set: "working", approve: "yes" }, { set: "working", force: true }]) expect(accepts(invalid)).toBe(false);
    expect(resolveApiRolePolicy("/api/v1/policy/working-rules", "POST").roles).toEqual(["OWNER"]);
  });

  test("only a signed-in owner can save the first rules with a session proof", () => {
    const path = "/policy/approval/init";
    const row = operation(path, "post", "201");
    expect(row.security).toEqual([{ sessionCookie: [] }]);
    expect(row.parameters?.filter(p => p.required).map(p => p.name)).toEqual([NATIVE_INTENT_HEADER, NATIVE_CSRF_HEADER, "Origin"]);
    expect(row.responses).toHaveProperty("409");
    expect(body(path, "201")({})).toBe(true);
    expect(body(path, "201")({ overwrite: true })).toBe(false);
  });

  test("shows the exact preset review, browser proof and signed approval fields", () => {
    const route = "/agents/proposals";
    const valid = body(route);
    const row = operation(route);
    expect(row.security).toEqual([{ sessionCookie: [] }]);
    expect(row.parameters?.filter(p => p.required).map(p => p.name)).toEqual([NATIVE_INTENT_HEADER, NATIVE_CSRF_HEADER, "Origin"]);
    expect(valid({ id: "helper" })).toBe(false);
    expect(valid({ id: "helper", description: "Sort a sample." })).toBe(true);
    expect(valid({ id: "helper", clone: "signed", approve: "1".repeat(64) })).toBe(true);
    expect(valid({ id: "helper", clone: "signed", tools: ["write"] })).toBe(false);
    expect(valid({ id: "helper", clone: "signed", approve: "yes" })).toBe(false);
    const run = body("/adapters/run");
    expect(operation("/adapters/run").responses).toHaveProperty("404");
    expect(run({ command: [] })).toBe(false);
    expect(run({ command: ["sample"], mode: "SANDBOX" })).toBe(true);
    expect(run({ command: ["sample"], mode: "FREE" })).toBe(false);
    expect(body("/adapters/init-project", "201")({})).toBe(false);
    expect(operation("/adapters/env", "get").parameters?.map(p => p.name)).toEqual(["agentId", "adapterId"]);
  });

  test("distinguishes a trigger from notification for all seven stations and a named decision", () => {
    const valid = body("/incidents/{id}/clock-events", "201");
    const base = { station: "health", at: "2026-01-01T00:00:00Z" };
    for (const station of STATIONS) expect(valid({ ...base, station, trigger: "example" })).toBe(true);
    expect(valid(base)).toBe(false);
    expect(valid({ ...base, at: "2026-02-30T12:00:00Z", trigger: "example" })).toBe(false);
    expect(valid({ ...base, notified: "clock" })).toBe(true);
    expect(valid({ ...base, trigger: "example", notified: "clock" })).toBe(false);
    expect(valid({ ...base, station: "unknown", trigger: "example" })).toBe(false);
    const review = body("/incidents/{id}/oversight", "201");
    expect(review({ decision: "ESCALATED" })).toBe(false);
    expect(review({ decision: "ESCALATED", rationale: "Requires human review." })).toBe(true);
    expect(review({ decision: "APPROVED", rationale: "Unclear" })).toBe(false);
  });

  test("documents a read-only monitoring preview, checked download and required comparisons", () => {
    const query = (name: string) => operation("/console/" + name, "get").parameters?.filter(p => p.in === "query");
    expect(query("monitoring/agents/{agentId}/post-market")?.map(p => p.name)).toEqual(["since", "until"]);
    expect(query("rewind/sessions/{sessionId}")).toMatchObject([{ name: "toTurn", required: true }]);
    expect(query("harness/diff")?.filter(p => p.required).map(p => p.name)).toEqual(["a", "b"]);
    const download = operation("/console/validation/packages/{name}", "get");
    const success = download.responses?.["200"] as { content: Record<string, unknown> };
    expect(Object.keys(success.content)).toEqual(["application/json", "text/html"]);
    expect(download.responses).toHaveProperty("409");
  });

  test("makes the restore preview, confirmation and blocked states explicit", () => {
    const path = "/enforce/resources";
    const restore = body(path + "/restore");
    for (const action of ["snapshot", "restore"]) {
      expect(operation(path + "/" + action, "post", action === "snapshot" ? "201" : "200").requestBody?.required).toBe(false);
    }
    expect(restore({})).toBe(true);
    expect(restore({ apply: true })).toBe(false);
    expect(restore({ apply: true, confirmManifestId: "other" })).toBe(false);
    expect(restore({ apply: true, confirmManifestId: "enforce-resources-" + "a".repeat(16) })).toBe(true);
    expect(restore({ force: true })).toBe(false);
    for (const action of ["validate", "evaluate", "manifest"]) {
      expect(operation(path + "/" + action, "get").responses).toHaveProperty("409");
    }
    expect(body(path + "/snapshot", "201")({})).toBe(true);
  });

  test("requires signed sample intent, short action labels and a bounded batch", () => {
    const path = "/watch/profiler/event";
    const post = operation(path);
    expect(post["x-amc-roles"]).toEqual(["OWNER"]);
    expect(post.parameters).toMatchObject([{ name: NATIVE_INTENT_HEADER, required: true },
      { name: NATIVE_CSRF_HEADER, required: false }]);
    const valid = body(path), agentId = "example";
    const single = { eventType: "tool_call", toolName: "list", latencyMs: 35 };
    expect(valid({ agentId, ...single })).toBe(true);
    expect(valid({ agentId, eventType: "tool_call" })).toBe(false);
    expect(valid({ agentId, eventType: "response", decision: "held" })).toBe(false);
    expect(valid({ agentId, events: [single, { eventType: "decision", decision: "held" }] })).toBe(true);
    expect(valid({ agentId, events: Array(257).fill(single) })).toBe(false);
    expect(valid({ agentId, ...single, timestamp: 0 })).toBe(false);
    for (const read of ["profile", "anomalies"]) {
      const entry = operation("/watch/profiler/" + read + "/{agentId}", "get");
      expect(entry.description).toContain("The caller supplies the data");
      expect(entry["x-amc-roles"]).toContain("VIEWER");
    }
  });

  test("shows plugin requests and applies only the ID of an approved action", () => {
    const apply = body("/plugins/execute");
    expect(apply({ pluginId: "demo" })).toBe(false);
    expect(apply({ approvalRequestId: "local-demo" })).toBe(true);
    expect(body("/plugins/registry/verify")({})).toBe(false);
    expect(body("/plugins/registry/init", "201")({ dir: "local" })).toBe(true);
    expect(body("/plugins/upgrade")({ registryId: "example" })).toBe(false);
    expect(body("/plugins/pack", "201")({ inputDir: "local", outFile: "out" })).toBe(false);
    expect(body("/plugins/registry/publish", "201")({ dir: "local", pluginFile: "test" })).toBe(false);
    operation("/shield/score-explainability/{runId}", "get");
    operation("/shield/red-team/status", "get");
  });

  test("distinguishes each of seven drift adapters and their version fields", () => {
    const sample = { provider: "local", model: "test", canaryId: "case", sampleSize: 5, scoreMean0to1: 0.9,
      refusalRate0to1: 0, latencyMsP95: 100, costUsdMean: 0, evidenceRefs: ["demo"] };
    const base = { baseline: [sample], candidate: [sample] };
    for (const name of ["promptLayer", "humanloop", "promptfoo", "patronus", "inspect", "tensorZero", "helm"]) {
      const path = "/watch/" + (name === "promptLayer" ? "" : name.toLowerCase() + "-") + "provider-drift";
      const valid = body(path);
      expect(valid(base)).toBe(false);
      const common = { provider: sample.provider, model: sample.model, canaryId: sample.canaryId, providerVersion: "1" };
      const extra = ["helm", "tensorZero", "promptfoo"].includes(name);
      if (extra) expect(valid({ ...base, [name]: { baseline: [common] } })).toBe(false);
      const metadata = [{ ...common, ...(extra ? { [name + "Version"]: "1" } : {}) }];
      expect(valid({ ...base, [name]: { baseline: metadata, candidate: metadata } })).toBe(true);
    }
    expect(body("/watch/live-drift")({ baselineWindow: { rows: [] } })).toBe(false);
    expect(body("/watch/judge-calibration")({ rubric: {}, calibrationSet: {}, judgments: [] })).toBe(false);
    const judge = operation("/watch/judge-calibration").requestBody?.content as Record<string, { schema: { properties: object } }>;
    for (const name of ["graphProof", "agentStockBenchmarkProof", "appeals", "sourceRefs"]) {
      expect(judge["application/json"]!.schema.properties).toHaveProperty(name);
    }
    expect(body("/watch/replay-corpus")({ rows: [] })).toBe(false);
  });

  test("makes the provenance and limits of claims, scores and demonstrations visible", () => {
    const sign = body("/score/trust/create-claim", "201");
    const fields = { agentId: "a", publicKeyHash: "hash", issuingWorkspace: "w", audience: "receiver" };
    expect(sign(fields)).toBe(false);
    expect(sign({ ...fields, sharedSecret: "disposable" })).toBe(true);
    expect(sign({ ...fields, sharedSecret: "disposable", ttlHours: 0 })).toBe(false);
    const issue = body("/passport/trust-token/issue", "201");
    expect(issue({ agentId: "a", claims: [] })).toBe(false);
    expect(issue({ agentId: "a", claims: [], secret: "disposable" })).toBe(true);
    operation("/score/trust/decay-presets", "get");
    operation("/score/lane/safety-research/questions", "get");
    for (const task of ["range-proof", "verify", "commitment", "secret-share"]) {
      const row = operation("/vault/zk/" + task);
      expect(row.description).toMatch(/demonstration/i);
      if (task === "range-proof" || task === "verify") {
        const res = row.responses?.["200"] as { content: Record<string, { schema: object }> };
        const validate = ajv.compile(res.content["application/json"]!.schema);
        const data = { zeroKnowledge: false, warning: "Demo", valid: false };
        expect(validate({ ok: true, data })).toBe(true);
        expect(validate({ ok: true, data: { ...data, zeroKnowledge: true } })).toBe(false);
      }
    }
    expect(body("/sbom/generate", "201")({})).toBe(false);
    expect(body("/benchmarks/replay-corpus")({ rows: [] })).toBe(false);
  });
});
