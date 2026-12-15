import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { saveProjectMetric } from "../src/observability/projectTraceMetrics.js";
import { createProjectTraceReader } from "../src/sdk/projectTraceReader.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { writeTraceLease } from "../src/watch/otlpSetup.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";
import { initWorkspace } from "../src/workspace.js";

const base = "/api/v1/trace-projections/";
const apis = [
  { name: "Studio", value: generateFullOpenApiSpec(), path: base, cookie: "sessionCookie" },
  {
    name: "public",
    value: YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8")),
    path: base.slice(4),
    cookie: "amcSessionCookie",
  },
];
function verifySchema(name: string, data: unknown, expected = true) {
  for (const contract of apis) {
    const schemas = Object.fromEntries(
      Object.entries(contract.value.components.schemas).filter(([n]) => n.startsWith("ProjectTrace"))
    );
    const validate = new Ajv({ strict: false }).compile({
      components: { schemas },
      $ref: "#/components/schemas/ProjectTrace" + name,
    });
    expect(validate(data), contract.name + ": " + JSON.stringify(validate.errors)).toBe(expected);
  }
}

describe("project trace HTTP and SDK contract parity", () => {
  let root: string, workspace: string, cookie: string, userId: string, proof: string;
  let api: Awaited<ReturnType<typeof startStudioApiServer>>;
  const scope = { projectId: "test", agentId: "agent-a" };
  const query = "?project=test&agent=agent-a";
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "amc-project-contract-"));
    workspace = join(root, "workspace");
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-qualification-passphrase");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initUsersConfig({ workspace, username: "bootstrap", password: "synthetic-bootstrap-password" });
    const user = addUser({ workspace, username: "owner", password: "synthetic-owner-password", roles: ["OWNER"] });
    cookie = "amc_session=" + createSession({ workspace, user }).token;
    userId = addUser({
      workspace,
      username: "viewer",
      password: "synthetic-viewer-password",
      roles: ["VIEWER"],
    }).userId;
    ensureLeaseRevocationStore(workspace);
    api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "synthetic-admin" });
    const options = await fetch(api.url + "/api/v1/native-tasks/options", { headers: { cookie } });
    expect(options.status).toBe(200);
    proof = (await options.json()).data.nativeCsrfToken;
    const token = issueLeaseForCli({
      workspace,
      agentId: scope.agentId,
      scopes: "hook:observe",
      ttl: "10m",
      routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(scope.projectId),
      models: "*",
      rpm: 60,
      tpm: 1,
    }).token;
    const spans = [
      { traceId: "a".repeat(32), spanId: "a".repeat(16) },
      { traceId: "a".repeat(32), spanId: "b".repeat(16), parentSpanId: "a".repeat(16), status: { code: 2 } },
    ];
    const delivered = await fetch(api.url + "/v1/traces", {
      method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": token },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
    });
    expect(delivered.status).toBe(200);
  }, 60_000);
  afterAll(async () => {
    if (api) await api.close();
    if (root) rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("publishes only human cookie security, actual query fields, write proof and error statuses", () => {
    for (const contract of apis) {
      expect(contract.value.components.securitySchemes[contract.cookie]).toMatchObject({
        in: "cookie",
        name: "amc_session",
      });
      for (const route of ["span", "spans", "export", "metric", "grants"]) {
        const op = contract.value.paths[contract.path + route][route === "grants" ? "post" : "get"];
        expect(op.security).toEqual([{ [contract.cookie]: [] }]);
        expect(op.responses["403"].content["application/json"].schema.$ref).toContain("ProjectTraceError");
        expect(op.responses["503"].content["application/json"].schema.$ref).toContain("ProjectTraceError");
        if (route === "grants") {
          expect(
            op.parameters
              .filter((p: any) => p.required)
              .map((p: any) => p.name)
              .sort()
          ).toEqual(["Origin", "x-amc-native-csrf", "x-amc-native-intent"]);
          for (const code of ["400", "405", "413", "415"]) expect(op.responses[code]).toBeDefined();
        } else {
          expect(
            op.parameters
              .filter((p: any) => p.required)
              .map((p: any) => p.name)
              .sort()
          ).toEqual(
            route === "span"
              ? ["agent", "event", "lease", "project"]
              : route === "metric"
              ? ["agent", "end", "project", "revision"]
              : ["agent", "project"]
          );
          if (route === "spans" || route === "export")
            expect(op.parameters.find((p: any) => p.name === "limit").schema).toEqual({
              type: "integer",
              minimum: 1,
              maximum: 100,
              default: 25,
            });
        }
      }
    }
  });

  it("distinguishes a linked conversation from the receiver seal in the SDK, browser and both contracts", async () => {
    const linked = { ...scope, projectId: "session-links" };
    const file = join(root, "session.lease");
    writeTraceLease({ workspace, agent: linked.agentId, project: linked.projectId, linkSessions: true }, file, true);
    const span = { traceId: "b".repeat(32), spanId: "7".repeat(16), attributes: [
      { key: "gen_ai.conversation.id", value: { stringValue: "synthetic-private-conversation" } }
    ] };
    const delivered = await fetch(api.url + "/v1/traces", { method: "POST",
      headers: { "content-type": "application/json", "x-amc-lease": readFileSync(file, "utf8").trim() },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [
        span, { ...span, spanId: "8".repeat(16), parentSpanId: span.spanId, attributes: [{ key: "session.id", value: { stringValue: "different" } }] }
      ] }] }] }) });
    expect(delivered.status).toBe(200);
    const sdk = createProjectTraceReader({ baseUrl: api.url, sessionCookie: cookie });
    const page = await sdk.list(linked);
    expect(page.spans).toHaveLength(2);
    const selected = page.spans.find(row => row.spanId === span.spanId)!;
    expect(page.spans.find(row => row.parentSpanId)?.parentState).toBe("unavailable");
    for (const conversationDigest of ["", " ", "0".repeat(63)]) {
      const malformed = { ...linked, conversationDigest };
      await expect(sdk.list(malformed)).rejects.toThrow("HTTP 400");
      await expect(sdk.exportPage(malformed)).rejects.toThrow("HTTP 400");
    }
    const filtered = await sdk.list({ ...linked, conversationDigest: selected.sourceSession!.digest });
    expect(filtered.spans.map(row => row.eventId)).toEqual([selected.eventId]);
    verifySchema("Page", page);
    const detail = await sdk.open(selected);
    verifySchema("Span", detail);
    expect(detail.sourceSession?.digest).toMatch(/^[a-f0-9]{64}$/);
    verifySchema("Span", { ...detail, sourceSession: { ...detail.sourceSession, digest: "plain" } }, false);
    const query = new URLSearchParams({ project: linked.projectId, agent: linked.agentId, event: detail.eventId, sourceLease: detail.leaseId });
    const viewer = await fetch(api.url + "/trace-investigation?" + query, { headers: { cookie } });
    expect(viewer.status).toBe(200);
    const html = await viewer.text();
    expect(html).toContain("Receiver session");
    expect(html).toContain(detail.sessionId);
    expect(html).toContain("Reported conversation digest");
    const conversation = html.match(/href="(\?[^"]+)"[^>]*>Show this conversation<\/a>/)?.[1];
    expect(conversation).toBeTruthy();
    const view = await fetch(api.url + "/trace-investigation" + conversation!.replaceAll("&amp;", "&"), { headers: { cookie } });
    expect(view.status).toBe(200);
    const list = await view.text();
    expect(list).toContain("span-" + selected.eventId);
    expect(list).not.toContain("span-" + page.spans.find(row => row.parentSpanId)!.eventId);
    expect(html).toContain(detail.sourceSession!.digest);
    expect(html).not.toContain("[object Object]");
    expect(html).not.toContain("synthetic-private-conversation");
  });

  it("validates both contracts against real SDK pages, cursor directions, null measurements, parent and detail", async () => {
    const sdk = createProjectTraceReader({ baseUrl: api.url, sessionCookie: cookie });
    const first = await sdk.list({ ...scope, limit: 1 });
    verifySchema("Page", first);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await sdk.list({ ...scope, limit: 1, cursor: first.nextCursor! });
    verifySchema("Page", second);
    expect(second.previousCursor).toEqual(expect.any(String));
    const all = await sdk.exportPage(scope);
    verifySchema("Page", all);
    expect(all.spans.map((s) => s.parentState).sort()).toEqual(["present", "root"]);
    const exported = await fetch(api.url + base + "export" + query, { headers: { cookie } });
    expect(exported.headers.get("content-disposition")).toBe('attachment; filename="trace-page.json"');
    const detail = await sdk.open(all.spans[0]!);
    verifySchema("Span", detail);
    expect(detail).toMatchObject({ inputTokens: null, outputTokens: null, observedMs: null });
    verifySchema("Span", { ...detail, inputTokens: -1 }, false);
    verifySchema("Span", { ...detail, rawPayload: "omitted" }, false);
    verifySchema("Span", { ...detail, traceId: "0".repeat(32) }, false);
  });

  it("validates real empty and measured metric windows from an immutable revision in both contracts", async () => {
    const revision = saveProjectMetric(workspace, {
      schema: "amc.project-trace-metric/v1",
      ...scope,
      name: "count",
      operation: "count",
      groupBy: "kind",
      traffic: "all",
      windowMs: 60_000,
      minimum: 1,
    });
    const read = (end: number, key = revision) =>
      fetch(api.url + base + "metric" + query + "&revision=" + key + "&end=" + end, { headers: { cookie } });
    const measured = await read(Date.now() + 1),
      empty = await read(60_000);
    expect([measured.status, empty.status]).toEqual([200, 200]);
    const sample = await measured.json(),
      missing = await empty.json();
    verifySchema("MetricSample", sample);
    verifySchema("MetricSample", missing);
    expect(sample.overall).toMatchObject({ status: "measured", value: 2, spanCount: 2 });
    expect(sample.issues[0]).toMatchObject({ status: "error", count: 1, examples: [{ spanId: "b".repeat(16) }] });
    expect(missing.overall).toMatchObject({ status: "empty", value: null, spanCount: 0 });
    expect((await read(Date.now(), "f".repeat(64))).status).toBe(404);
  });

  it("matches authenticated refusal, invalid filter, missing source, strict signed grant and body bounds", async () => {
    const issue = { action: "issue", ...scope, subjectUserId: userId, expiresMs: Date.now() + 60_000 };
    const revoke = { action: "revoke", ...scope, subjectUserId: userId };
    verifySchema("GrantChange", issue);
    verifySchema("GrantChange", revoke);
    verifySchema("GrantChange", { ...revoke, expiresMs: issue.expiresMs }, false);
    const headers = {
      cookie,
      origin: api.url,
      "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1",
      "x-amc-native-csrf": proof,
    };
    const post = (body: string, extra: Record<string, string> = {}) =>
      fetch(api.url + base + "grants", { method: "POST", headers: { ...headers, ...extra }, body });
    for (const [response, code] of [
      [await fetch(api.url + base + "spans" + query, { headers: { "x-amc-admin-token": "synthetic-admin" } }), 403],
      [await fetch(api.url + base + "spans" + query + "&limit=101", { headers: { cookie } }), 400],
      [await fetch(api.url + base + "span" + query + "&lease=x&event=y", { headers: { cookie } }), 404],
      [await post(JSON.stringify(issue), { "x-amc-native-csrf": "invalid" }), 403],
      [await post("x".repeat(4097)), 413],
      [await post("{}", { "content-type": "text/plain" }), 415],
    ] as const) {
      expect(response.status).toBe(code);
      verifySchema("Error", await response.json());
    }
    for (const [change, changed] of [
      [issue, true],
      [issue, false],
      [revoke, true],
    ] as const) {
      const response = await post(JSON.stringify(change));
      expect(response.status).toBe(200);
      const result = await response.json();
      verifySchema("GrantResult", result);
      expect(result).toMatchObject({ action: change.action, changed });
    }
  });
});

it("publishes both experiment submissions at their actual Studio URLs", () => {
  const [studio, published] = apis;
  const comparison = "/v1/decision-reads/comparison";
  const run = "/experiments/{experimentId}/run";
  expect(studio.value.paths["/api" + comparison].post).toBeDefined();
  expect(studio.value.paths[run].post).toBeDefined();
  const paths = published.value.paths;
  const servers = published.value.servers as Array<{ url: string }>;
  expect(servers.length).toBeGreaterThan(0);
  for (const route of [comparison, run]) {
    const item = paths[route];
    expect(item.post.security).toContainEqual({ amcSessionCookie: [] });
    const effective = (item.post.servers ?? item.servers ?? servers) as Array<{ url: string }>;
    expect(effective.map(server => server.url + route)).toEqual(
      servers.map(server => (route === run ? server.url.replace(/\/api$/, "") : server.url) + route)
    );
  }
});

it("publishes the coordinated trial bounds and the location of the resume key", () => {
  for (const contract of apis) {
    const post = contract.value.paths["/experiments/{experimentId}/run"].post;
    const request = post.requestBody.content["application/json"].schema;
    const trial = request.oneOf[0].properties.executeTrials.properties;
    const bounds = [trial.maxSteps, trial.limits.properties.maxExecutions, trial.limits.properties.trialTimeoutMs];
    const validate = new Ajv({ strict: false });
    for (const bound of bounds) {
      if (contract.name === "public") expect(bound).toMatchObject({ minimum: 0, exclusiveMinimum: true });
      const numeric = contract.name === "public" ? { ...bound, exclusiveMinimum: bound.minimum } : bound;
      expect(validate.validate(numeric, 1)).toBe(true);
      expect(validate.validate(numeric, 0)).toBe(false);
    }
    expect(request.not).toEqual({ required: ["resumeKey"] });
    const allowsKeyLocation = validate.compile({ type: "object", not: request.not });
    expect(allowsKeyLocation({ candidateWindow: "1h", resumeKey: "test" })).toBe(false);
    expect(allowsKeyLocation({ executeTrials: { providerId: "stub", resumeKey: "test" } })).toBe(true);
  }
});
