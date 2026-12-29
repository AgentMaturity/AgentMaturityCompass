import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { Ajv } from "ajv";

import { nativeTaskEndpoints } from "../src/studio/nativeTaskOpenapi.js";
import { NativeTaskServiceError } from "../src/studio/nativeTaskTypes.js";
import { storeIdFixture } from "./helpers/storeIdFixture.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import {
  generateFullOpenApiSpec,
  openapiGenerateCli,
  renderOpenApiYaml,
  validateOpenApiContractConsistency,
} from "../src/studio/openapi.js";

describe("full OpenAPI contract", () => {
  test("allowed AIs require sign-in and the owner mutation headers", () => {
    const path = generateFullOpenApiSpec().paths["/api/v1/policy/allowed-ais"]!;
    for (const method of [path.get, path.post]) expect(method).toMatchObject({ security: [{ sessionCookie: [] }] });
    for (const name of ["x-amc-native-intent", "x-amc-native-csrf", "Origin"])
      expect(path.post).toMatchObject({ parameters: expect.arrayContaining([expect.objectContaining({ name, required: true })]) });
    const schema = ["responses", "200", "content", "application/json", "schema", "properties", "data", "properties"];
    for (const rows of ["ais", "choices"]) {
      expect(path.get).toHaveProperty([...schema, rows, "items", "properties"], expect.objectContaining({ address: expect.any(Object), addressBefore: expect.any(Object) }));
      expect(path.get).toHaveProperty([...schema, rows, "items", "required"], expect.not.arrayContaining(["address"]));
    }
    expect(path.post).toHaveProperty(["requestBody", "content", "application/json", "schema", "oneOf", 0], expect.objectContaining({ additionalProperties: false,
      required: ["expectedRegistrySha256", "clientRequestId", "ais"], properties: expect.objectContaining({ addresses: expect.objectContaining({ additionalProperties: { type: "string" } }) }) }));
  });
  test("personal program chats take only a local session and require native mutation headers", () => {
    const { paths } = generateFullOpenApiSpec();
    const programs = Object.entries(paths).filter(([path]) => path.startsWith("/api/v1/program-chats"));
    expect(programs).toHaveLength(11);
    for (const [,methods] of programs) {
      for (const operation of Object.values(methods)) expect(operation).toMatchObject({security:[{sessionCookie:[]}]});
      if (methods.post) for (const name of ["x-amc-native-intent","x-amc-native-csrf","Origin"])
        expect(methods.post).toMatchObject({ parameters:expect.arrayContaining([expect.objectContaining({name,in:"header",required:true})]) });
    }
  });
  test("a change that only a browser session can make always needs the proof of the browser", () => {
    for (const [path, methods] of Object.entries(generateFullOpenApiSpec().paths)) for (const [verb, operation] of Object.entries(methods) as [string, OpenApiOperation][]) {
      if (JSON.stringify(operation.security) !== JSON.stringify([{ sessionCookie: [] }])) continue;
      for (const { name, required } of operation.parameters ?? []) {
        if (["x-amc-native-intent", "x-amc-native-csrf", "Origin"].includes(String(name))) expect(required, `${verb} ${path} ${String(name)}`).toBe(true);
      }
    }
  });
  test("a chat request names each refusal as a client gets it, with its status", () => {
    const paths = nativeTaskEndpoints(), words = JSON.stringify(paths);
    for (const code of ["PAGE_OFF", "PAGE_MOVED", "PDF_NO_WORDS", "PDF_UNREADABLE", "PDF_NO_READER", "HELPER_FINISHED", "COMMAND_FINISHED"]) {
      expect(words).toContain(new NativeTaskServiceError(code, 409, "").code);
      expect(words).not.toMatch(new RegExp(`(?<!NATIVE_)${code}`));
    }
    for (const [path, verb, statuses] of [["open-page", "post", [403, 409, 422, 502, 504]], ["pdf-words", "post", [409, 422]], ["{taskId}/output", "get", [404, 409, 410, 413, 415]]] as const) {
      expect(Object.keys(paths["/api/v1/native-tasks/" + path]![verb]!.responses!), path).toEqual(expect.arrayContaining(statuses.map(String)));
    }
  });
  test("only signed-in people can review and download complete case files", () => {
    const { paths } = generateFullOpenApiSpec();
    for (const [path, verb, roles] of [
      ["/audit/binder/preview", "post", ["OWNER"]],
      ["/audit/binder/export", "post", ["OWNER"]],
      ["/audit/binder/reviews/{approvalRequestId}", "get", ["APPROVER", "AUDITOR", "OWNER"]],
      ["/audit/binders/{binderId}/file", "get", ["AUDITOR", "OWNER"]]
    ] as const) {
      expect(paths[path]?.[verb]).toMatchObject({ "x-amc-roles": roles, security: [{ sessionCookie: [] }] });
    }
    expect(paths["/audit/binders/{binderId}/file"]?.get).toHaveProperty(
      ["responses", "200", "content", "application/gzip", "schema", "format"], "binary");
    expect(paths["/audit/binders/{binderId}/verify"]?.get).toHaveProperty(
      ["responses", "422", "content", "application/json", "schema", "properties", "ownKey", "type"], "boolean");
  });

  test("all OpenAPI documents use the package version and local Studio server port", async () => {
    const { generateBridgeOpenApiSpec } = await import("../src/setup/integrationScaffold.js");
    const { resolveListenPolicy } = await import("../src/studio/listenPolicy.js");
    const { apiPort } = resolveListenPolicy({ env: {}, hostMode: false });
    const version = JSON.parse(readFileSync("package.json", "utf8")).version;
    const source = readFileSync("website/openapi.yaml", "utf8");
    const published = YAML.parse(source);
    expect([generateBridgeOpenApiSpec(), generateFullOpenApiSpec(), published].map(doc => doc.info.version))
      .toEqual([version, version, version]);
    expect(published.servers[0].url).toBe("http://localhost:" + apiPort + "/api");
    const ports: number[] = [];
    JSON.stringify(published, (key, value) => {
      if (key === "servers" && Array.isArray(value)) for (const { url } of value) {
        const local = /^http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(url);
        if (local) ports.push(Number(local[1]));
      }
      return value;
    });
    expect(ports.length).toBeGreaterThan(1);
    expect(new Set(ports)).toEqual(new Set([apiPort]));
  });

  // Nothing else runs the publisher, so a broken marker pair left the document stale for days.
  test("website/openapi.yaml is exactly what the native and A4 publisher writes from the build", () => {
    const run = spawnSync(process.execPath, ["scripts/update-native-task-openapi.mjs", "--check"], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  test("host probes describe public summaries and the event stream needs a host session", () => {
    const spec = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    const paths = spec.paths;
    for (const name of ["healthz", "readyz", "events"]) {
      const op = paths["/host/" + name]?.get;
      expect(op?.servers[0].url).toBe("https://{workspaceHost}");
      expect(op.security.some((rule: object) => !Object.keys(rule).length) || !op.security.length).toBe(name !== "events");
    }
    expect(paths["/host/readyz"].get.responses["503"].description).toContain("workspace");
    expect(paths["/host/events"].get.security).toEqual([{ hostIdentity: [] }, { legacyHostSession: [] }]);
    expect(paths["/host/events"].get.responses["200"].content["text/event-stream"]).toBeDefined();
  });

  test("practice registration and attaching a plan describe the exact owner requests", () => {
    const site = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    const id = "a0fbbf1b-d153-41da-bfcc-769222cc278e";
    const ajv = new Ajv({ strict: true, formats: { uuid: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i } });
    for (const [spec, root, session] of [[site, "/v1/a4", "amcSessionCookie"], [generateFullOpenApiSpec(), "/api/v1/a4", "sessionCookie"]] as const) {
      const writes = Object.keys(spec.paths).filter(path => path.startsWith(root + "/") && spec.paths[path].post);
      expect(writes.length).toBeGreaterThan(50);
      for (const path of writes) {
        const op = spec.paths[path].post;
        expect(op.security, path).toEqual([{ [session]: [] }]);
        expect(op.parameters.filter((p: { in: string; required: boolean }) => p.in === "header" && p.required)
          .map((p: { name: string }) => p.name).sort(), path).toEqual(["Origin", "x-amc-native-csrf", "x-amc-native-intent"]);
      }
      const practice = spec.paths[root + "/connections/practice"]?.post;
      const attach = spec.paths[root + "/projects/{projectId}/mechanic/attach"]?.post;
      for (const [op, schema] of [[practice, "A4PracticeConnection"], [attach, "A4MechanicAttach"]]) {
        expect(op?.security).toEqual([{ [session]: [] }]);
        expect(op.requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/" + schema);
        expect(op.parameters.some((p: { name: string; required: boolean }) => p.name === "x-amc-native-intent" && p.required)).toBe(true);
      }
      const accepts = ajv.compile(spec.components.schemas.A4PracticeConnection);
      const selection = { agentId: "example", model: "model-id" };
      for (const request of [{ action: "choices" }, { action: "inspect", targetId: id },
        { action: "review", ...selection }, { action: "register", ...selection, digest: "a".repeat(64) },
        { action: "run", targetId: id, clientRequestId: id }, { action: "revoke", targetId: id }]) {
        expect(accepts(request)).toBe(true);
        expect(accepts({ ...request, password: "never-accepted" })).toBe(false);
      }
      expect(accepts({ action: "register", ...selection })).toBe(false);
      expect(accepts({ action: "run", targetId: id })).toBe(false);
      expect(accepts({ action: "revoke", targetId: "bad" })).toBe(false);
      const validPlan = ajv.compile(spec.components.schemas.A4MechanicAttach);
      expect(validPlan({ planId: "mplan_1", expectedHeadSeq: 5, clientRequestId: id })).toBe(true);
      expect(validPlan({ planId: "mplan_1", clientRequestId: id })).toBe(false);
      expect(attach.responses["201"].content["application/json"].schema.$ref).toBe("#/components/schemas/A4MechanicAttached");
      expect(attach.responses["200"].content["application/json"].schema.$ref).toBe("#/components/schemas/A4MutationResponse");
    }
  });

  test("the guided run summary documents only session access and its actual signed response", () => {
    const spec = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    const trial = spec.paths["/v1/a4/projects/{projectId}/trial/manifest"].post;
    expect(trial.security).toEqual([{ amcSessionCookie: [] }]);
    for (const name of ["x-amc-native-intent", "x-amc-native-csrf", "Origin"])
      expect(trial.parameters).toContainEqual(expect.objectContaining({ name, in: "header", required: true }));
    expect(trial.responses["200"].content["application/json"].schema.$ref).toBe("#/components/schemas/A4SignedTrial");
    expect(spec.components.schemas.A4SignedTrial.properties.data.required).toEqual(["manifest", "keyFingerprint", "runCode"]);
  });

  test("publishes native routes with the public server prefix, declared auth and OpenAPI 3.0 schemas", () => {
    const spec = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    expect(spec.openapi).toBe("3.0.3");
    const endpoints = Object.entries(spec.paths).filter(([path]) => path.includes("native-tasks"));
    expect(endpoints.map(([path]) => path).sort()).toEqual([
      "/v1/native-tasks", "/v1/native-tasks/files", "/v1/native-tasks/open-page", "/v1/native-tasks/options", "/v1/native-tasks/pdf-words", "/v1/native-tasks/{taskId}",
      ...["archive", "background", "background/stop", "cancel", "draft", "fork", "go-past", "helpers", "helpers/{helperId}", "helpers/{helperId}/stop", "live", "memory", "shorten", "next", "output", "release", "resume", "steer", "timeline", "title", "turn", "verify"].map(action => `/v1/native-tasks/{taskId}/${action}`)
    ].sort());
    expect(Object.keys(spec.paths["/v1/native-tasks/{taskId}/background"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/v1/native-tasks/{taskId}/background/stop"])).toEqual(["post"]);
    expect(Object.keys(spec.paths["/v1/native-tasks/{taskId}/timeline"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/v1/native-tasks/{taskId}/live"])).toEqual(["get"]);
    expect(Object.keys(spec.paths["/v1/native-tasks/{taskId}/live"].get.responses["200"].content)).toEqual(["text/event-stream"]);
    expect(spec.components.schemas.NativeTaskTurn.properties.expectedRevision.maximum).toBe(1_000);
    expect(spec.components.schemas.NativeTaskTitle.properties.title.description).toContain("at most 80 visible characters");
    expect(spec.components.schemas.NativeTaskFork.anyOf[0]).toEqual({ required: ["words"] });
    expect(spec.components.schemas.NativeTaskStart.properties.maxTokens.maximum).toBe(64_000);
    expect(spec.components.schemas.NativeTaskTimelineResponse.properties.data.properties.events.maxItems).toBe(256);
    expect(spec.paths["/v1/native-tasks"].get.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "includeArchived", in: "query", schema: { type: "boolean", default: false } })
    ]));
    expect(spec.components.schemas.NativeTask.properties.archived).toEqual({ type: "boolean" });
    for (const [path, methods] of endpoints) {
      expect(path.startsWith("/v1/native-tasks")).toBe(true);
      for (const server of spec.servers) {
        const base = server.url.replace("{host}", "amc.example.com");
        const concretePath = path.replace("{taskId}", "a".repeat(64)).replace("{helperId}", "helper-1");
        expect(new URL(base + concretePath).pathname).toBe("/api" + concretePath);
      }
      for (const operation of Object.values(methods as Record<string, any>)) {
        expect(operation.security).toEqual(/\/(draft|files|next|open-page|pdf-words)$/.test(path) ? [{ amcSessionCookie: [] }] : [{ amcAdminToken: [] }, { amcSessionCookie: [] }]);
        for (const scheme of operation.security.flatMap((requirement: object) => Object.keys(requirement))) {
          expect(spec.components.securitySchemes).toHaveProperty(scheme);
        }
      }
    }
    function inspect(value: unknown): void {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) return value.forEach(inspect);
      const node = value as Record<string, unknown>;
      expect(node.type).not.toBe("null");
      expect(Array.isArray(node.type)).toBe(false);
      expect(node).not.toHaveProperty("const");
      if (typeof node.$ref === "string" && node.$ref.startsWith("#/components/schemas/")) {
        expect(spec.components.schemas).toHaveProperty(node.$ref.split("/").at(-1)!);
      }
      Object.values(node).forEach(inspect);
    }
    endpoints.forEach(([, methods]) => inspect(methods));
    Object.entries(spec.components.schemas).filter(([name]) => name.startsWith("NativeTask"))
      .forEach(([, schema]) => inspect(schema));
    expect(spec.components.schemas.NativeTask.properties.sessionId).toMatchObject({ type: "string", nullable: true });
    // Preserve the reference constraints; nullable next to a $ref would be
    // ignored in 3.0, while a bare nullable object would admit invalid objects.
    expect(spec.components.schemas.NativeTask.properties.validationSelection).toEqual({ oneOf: [
      { $ref: "#/components/schemas/NativeTaskValidationSelection" },
      { type: "object", nullable: true, enum: [null] }
    ] });
    expect(spec.components.schemas.NativeTaskValidationSelection).toMatchObject({
      type: "object", additionalProperties: false, required: ["configSha256", "checkIds"]
    });
    expect(spec.components.schemas.NativeTaskOptions.properties.providers.items.properties.credential)
      .toMatchObject({ type: "object", nullable: true });
    for (const contract of [spec, generateFullOpenApiSpec()]) {
      for (const action of ["decide", "cancel"]) {
        const parameters = contract.paths[`/approvals/requests/{id}/${action}`].post.parameters;
        expect(parameters).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: "x-amc-native-intent", in: "header", required: true }),
          expect.objectContaining({ name: "x-amc-native-csrf", in: "header", description: expect.stringContaining("Required with a human session cookie") }),
          expect.objectContaining({ name: "Origin", in: "header", description: expect.stringContaining("Required for cookie mutations") })
        ]));
      }
    }
  });
  test("limits chat drafts, AI suggestions and the clinic to personal sessions", () => {
    const spec = generateFullOpenApiSpec(), base = "/api/v1/a4/examples";
    for (const path of ["/api/v1/native-tasks/files", "/api/v1/native-tasks/{taskId}/draft", "/api/v1/native-tasks/{taskId}/next", "/api/v1/native-tasks/open-page", base, base + "/{id}",
      base + "/{id}/continue", base + "/{id}/approvals/requests/{requestId}/view", base + "/{id}/approvals/requests/{requestId}/decide", base + "/{id}/file"]) {
      expect(spec.paths[path], path).toBeDefined();
      for (const op of Object.values(spec.paths[path]!)) expect(op).toMatchObject({ security: [{ sessionCookie: [] }] });
    }
    for (const path of ["output", "background", "background/stop"]) {
      const route = spec.paths[`/api/v1/native-tasks/{taskId}/${path}`];
      expect(route?.[path.endsWith("/stop") ? "post" : "get"]).toMatchObject({ security: [{ adminToken: [] }, { sessionCookie: [] }] });
    }
    expect(spec.components.schemas.A4CreateProject).toMatchObject({ properties: { fromChat: {
      additionalProperties: false, required: ["taskId", "revision", "answerSha256"]
    } } });
  });
  test("documents C20 steering inputs and the signed request receipt in Studio", () => {
    const spec = generateFullOpenApiSpec();
    expect(spec.paths["/api/v1/native-tasks/{taskId}/steer"]?.post).toMatchObject({
      security: [{ adminToken: [] }, { sessionCookie: [] }],
      requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/NativeTaskSteer" } } } },
      responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/NativeTaskSteerResponse" } } } } }
    });
    expect(spec.components.schemas.NativeTaskSteer).toMatchObject({ additionalProperties: false, required: ["expectedRevision", "text"] });
    expect(spec.components.schemas.NativeTaskSteerResponse).toMatchObject({
      properties: { data: { oneOf: [
        { required: ["status", "turn", "requestEventId"] },
        { required: ["status", "turn", "reason"], properties: { status: { enum: ["not-consumed", "refused"] } } },
        { required: ["status", "turn", "reason"], properties: { status: { const: "pending" }, turn: { type: ["integer", "null"], enum: [null] } } }
      ] } }
    });
  });
  test("every documented result route references ClaimResult (P0-23)", async () => {
    const { API_RESULT_ROUTES } = await import("../src/api/resultRouteRegistry.js");
    const spec = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    for (const contract of [spec, generateFullOpenApiSpec()]) {
      expect(Object.keys(contract.components.schemas)).toEqual(expect.arrayContaining(["ClaimKind", "StatusDimensions", "ClaimResult"]));
    }
    let documented = 0;
    for (const route of API_RESULT_ROUTES) {
      const shape = route.path.replace(/^\/api/, "").replace(/:\w+/g, "{}");
      const key = Object.keys(spec.paths).find((path) => path.replace(/\{[^}]+\}/g, "{}") === shape);
      const operation = key ? spec.paths[key][route.method.toLowerCase()] : undefined;
      if (!operation) continue;
      documented += 1;
      expect(JSON.stringify(operation.responses), `${route.method} ${route.path}`).toContain("#/components/schemas/ClaimResult");
    }
    expect(documented).toBeGreaterThanOrEqual(51);
  });

  test("Studio and the downloadable contract offer only the single agent a run checks", () => {
    const spec = generateFullOpenApiSpec();
    const site = YAML.parse(readFileSync(new URL("../website/openapi.yaml", import.meta.url), "utf8"));
    const expected = spec.components.schemas.AssuranceRunRequest;
    expect(expected).toMatchObject({ properties: { scope: { enum: ["agent"], default: "agent" }, windowDays: { type: "integer", minimum: 1 } } });
    const valid = new Ajv({ strict: false }).compile(expected!);
    expect(valid({ scopeType: "NODE" })).toBe(false);
    expect(valid({ scopeId: "missing/agent" })).toBe(false);
    expect(valid({ scopeType: "AGENT", scopeId: "pilot" })).toBe(true);
    for (const path of ["/assurance/run", "/v1/assurance"]) {
      expect(site.paths[path].post.requestBody.content["application/json"].schema, path).toEqual(expected);
    }
    for (const paths of [spec.paths, site.paths] as Record<string, { post: OpenApiOperation }>[]) {
      const { responses } = paths["/assurance/run"]!.post;
      expect(Object.keys(responses!).sort()).toEqual(["200", "400", "401", "403", "409", "423"]);
      expect(responses!["409"]).toMatchObject({ description: expect.stringContaining("AGENT_RESPONDER_UNAVAILABLE") });
      expect(responses!["200"]).toMatchObject({ content: { "application/json": { schema: { allOf: [
        { properties: Object.fromEntries(["run", "report", "findings", "traceRefs", "saved", "transparency"].map(name => [name, expect.anything()])) },
        { $ref: "#/components/schemas/ClaimResult" }] } } } });
    }
  });

  test("describes stop history, attributed reviews, signed-in lifts and selected assurance runs", () => {
    const { paths } = generateFullOpenApiSpec();
    expect(paths["/api/v1/runtime/kill-switch"]?.get).toMatchObject({ parameters: [{ name: "ended" }] });
    expect(JSON.stringify(paths["/api/v1/incidents/{id}"]?.get)).toContain("rejectedReviews");
    expect(paths["/api/v1/incidents/{id}"]?.patch).toHaveProperty("responses.409");
    expect(paths["/api/v1/fleet/freeze/lift"]?.post).toMatchObject({ security: [{ sessionCookie: [] }] });
    for (const path of ["/assurance/runs", "/assurance/runs/{runId}"])
      expect(paths[path]?.get).toMatchObject({ parameters: expect.arrayContaining([expect.objectContaining({ name: "agentId" })]) });
  });

  test("includes studio + bridge + gateway endpoints", () => {
    const spec = generateFullOpenApiSpec();

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths).toHaveProperty("/bridge/telemetry"); // bridge
    expect(spec.paths).toHaveProperty("/bridge/openai/v1/chat/completions"); // bridge
    expect(spec.paths).toHaveProperty("/api/readyz"); // studio
    expect(spec.paths).toHaveProperty("/runs/{runId}/report"); // diagnostic report readiness
    expect(spec.paths).toHaveProperty("/openai/v1/chat/completions"); // Gateway listener
    expect(spec.paths).not.toHaveProperty("/gateway/{provider}/{path}");
  });

  test("standalone Studio paths are explicit and host aliases declare the workspace base", () => {
    const { paths } = generateFullOpenApiSpec();
    for (const path of ["/agents", "/agents/{agentId}/status", "/assurance/runs", "/forecast/latest", "/readyz",
      "/cgx/graph/latest", "/plugins/installed", "/leases", "/leases/status", "/api/v1/watch/hooks", "/api/v1/mcp/servers"]) {
      expect(paths[path], path).toHaveProperty("get");
    }
    for (const path of ["/assurance/run", "/cgx/build", "/diagnostic/run", "/leases/issue", "/leases/revoke", "/agents/{agentId}/lease", "/api/v1/a4/connections/watch", "/api/v1/a4/connections/channels"]) {
      expect(paths[path], path).toHaveProperty("post");
    }
    expect(paths["/api/leases/status"]).toMatchObject({ get: { servers: [{ url: "/w/{workspaceId}" }], security: [{ sessionCookie: [] }] } });
    expect(paths["/api/leases/issue"]).toMatchObject({ post: { servers: [{ url: "/w/{workspaceId}" }] } });
    expect(paths["/api/readyz"]).toMatchObject({ get: { servers: [{ url: "/w/{workspaceId}" }] } });
    expect(paths["/api/cgx/graph"]).toBeUndefined();
    expect(paths["/api/plugins"]).toBeUndefined();
    expect(paths["/api/approvals/{agentId}/{approvalId}/signing-statement"]).toHaveProperty("get");
  });

  test("documents schemas for key endpoint responses", () => {
    const published = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
    const routes = published.paths;
    for (const path of ["chats/search", "copies/take-over", "keeping/copies", "keeping/copies/try",
      "keeping/copies/plan", "keeping/copies/plan/end"]) {
      const action = routes["/v1/" + path].post;
      expect(action.security).toEqual([{ amcSessionCookie: [] }]);
      for (const name of ["Origin", "x-amc-native-intent", "x-amc-native-csrf"]) {
        expect(action.parameters, path).toContainEqual(expect.objectContaining({ in: "header", name, required: true }));
      }
    }
    expect(routes["/v1/copies/take-over"].post.requestBody.content["application/json"].schema.properties.mark.description).toContain("GET /copies/work");
    expect(routes["/v1/copies/work"].get.responses["200"].content["application/json"].schema.properties.data.required).toContain("mark");
    for (const path of ["/auth/me", "/passport/verify"]) {
      expect(routes[path].servers.map((server: { url: string }) => new URL(server.url).pathname)).toEqual(["/", "/"]);
    }
    for (const path of ["keeping/copies", "keeping/copies/try", "keeping/copies/plan", "keeping/copies/plan/end"])
      expect(routes["/v1/" + path].post.responses["400"], path).toMatchObject({ description: expect.stringContaining("INPUT_INVALID") });
    expect(routes["/v1/keeping/copies/plan"].post.responses["400"].description).toContain("COPY_PASSWORD_SHORT");
    expect(routes["/v1/keeping/copies/try"].post.responses["403"].description).toContain("COPY_PASSWORD_WRONG");
    const me = routes["/auth/me"].get.responses["200"].content["application/json"].schema;
    expect(me.properties.osUser).toMatchObject({ type: "string" });
    for (const name of ["osUser", "secondStep", "endsTs", "lent", "a4Preview"]) {
      expect(me.properties).toHaveProperty(name);
      expect(me.required).not.toContain(name);
    }
    for (const status of ["200", "422"])
      expect(JSON.stringify(routes["/passport/verify"].post.responses[status].content["application/json"].schema)).toContain('"report":{"type":"object"');
    const passport = routes["/passport/verify"].post.requestBody.content["application/json"].schema;
    const verify = new Ajv().compile(passport);
    expect(verify({ file: "agent.amc" })).toBe(true);
    expect(verify({ data: "YQ==" })).toBe(true);
    expect(verify({ approvalRequestId: "request" })).toBe(false);
    const response = (path: string) => routes["/v1/" + path].get.responses["200"].content["application/json"].schema.properties.data;
    expect(response("console/house-rules").properties.noRuleSet.enum).toEqual([true]);
    expect(response("console/house-rules").required).not.toContain("noRuleSet");
    expect(response("policy/allowed-ais").properties.ais.items.properties.addressChange.type).toBe("string");
    expect(response("policy/ai-rules").properties.earlier.type).toBe("string");
    expect(response("policy/ai-rules").properties.commands.properties.lookFirst.type).toBe("boolean");
    expect(response("keeping/copies").properties.plan.anyOf).toContainEqual(expect.objectContaining({ nullable: true, enum: [null] }));
    const omitted = response("chats/terminal/{session}").properties.memory.properties.answersLeftOut;
    expect(omitted).toEqual(published.components.schemas.NativeTask.properties.memory.properties.answersLeftOut);
    const valid = new Ajv().compile(omitted);
    expect(valid([{ message: 2, count: 1 }, { message: 3, count: 0, shortForm: true }])).toBe(true);
    expect(valid([{ message: 3, count: 0 }])).toBe(false);
    expect(valid([{ message: 3, count: 1, shortForm: false }])).toBe(false);

    const spec = generateFullOpenApiSpec();
    const ready = spec.paths["/api/readyz"] as Record<string, any>;
    const issueLease = spec.paths["/api/leases/issue"] as Record<string, any>;

    expect(ready.get.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/ReadinessResponse"
    );
    expect(issueLease.post.responses["200"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/LeaseToken"
    );
  });

  test("provides reusable error schema", () => {
    const spec = generateFullOpenApiSpec();
    expect(spec.components.schemas).toHaveProperty("ErrorResponse");
    expect(spec.components.schemas).toHaveProperty("EvidenceReadiness");
    expect(spec.components.schemas).toHaveProperty("DiagnosticReport");
  });

  test("passes contract consistency checks with no errors", () => {
    const spec = generateFullOpenApiSpec();
    const issues = validateOpenApiContractConsistency(spec);
    const errors = issues.filter((i) => i.severity === "error");

    expect(errors).toEqual([]);
  });

  test("renders YAML containing title and auth schemes", () => {
    const yaml = renderOpenApiYaml();
    expect(yaml).toContain("title: AMC — Agent Maturity Compass API");
    expect(yaml).toContain("adminToken:");
    expect(yaml).toContain("leaseToken:");
  });

  test("writes YAML from the ESM CLI handler", () => {
    const root = mkdtempSync(join(tmpdir(), "amc-openapi-"));
    try {
      const output = join(root, "nested", "openapi.yaml");
      const result = openapiGenerateCli({ out: output });
      expect(result.path).toBe(output);
      expect(existsSync(output)).toBe(true);
      expect(readFileSync(output, "utf8")).toContain("/runs/{runId}/report:");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test("a running Studio answers only with fields that the published contract names", async () => {
  /** Every field of an answer that its schema leaves out. */
  const unnamed = (value: unknown, schema: any, at: string): string[] => Array.isArray(value) ? value.flatMap(item => unnamed(item, schema?.items, `${at}[]`))
    : value === null || typeof value !== "object" || !schema?.properties ? []
      : Object.entries(value).flatMap(([name, inner]) => name in schema.properties ? unnamed(inner, schema.properties[name], `${at}.${name}`) : [`${at}.${name}`]);
  const fixture = storeIdFixture(), { paths } = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
  try {
    const studio = await fixture.studio();
    for (const [address, path] of [["/auth/me", "/auth/me"], ["/api/v1/policy/ai-rules", "/v1/policy/ai-rules"], ["/api/v1/policy/allowed-ais", "/v1/policy/allowed-ais"], ["/api/v1/keeping/copies", "/v1/keeping/copies"]]) {
      const answer = await studio.get(address!, "OWNER");
      expect(answer.status, address).toBe(200);
      expect(unnamed(JSON.parse(answer.text), paths[path!].get.responses["200"].content["application/json"].schema, address!)).toEqual([]);
    }
    for (const path of ["/v1/regulatory/eu-ai-act", "/v1/regulatory/owasp-llm", "/v1/security/sleeper-detection", "/v1/security/gaming-resistance"]) {
      const answer = await studio.get("/api" + path, "OWNER"); // a folder that does not hold the source of AMC
      expect(answer.status, path).toBe(422);
      expect(paths[path].get.responses, path).toHaveProperty("422");
    }
  } finally { await fixture.cleanUp(); }
}, 60_000);

test("Studio and the published contract tell a personal pause from an automatic rest", () => {
  const publicSpec = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
  for (const [spec, prefix, yes] of [
    [generateFullOpenApiSpec(), "/api/v1", { const: true }],
    [publicSpec, "/v1", { enum: [true] }]
  ] as const) {
    const schemas = spec.components.schemas;
    expect(schemas.NativeTaskRelease).toMatchObject({ required: ["expectedRevision"], properties: { intent: { enum: ["end-permission", "rest"] } } });
    expect(schemas.NativeTask.properties.pausedByPerson).toMatchObject(yes);
    expect(schemas.NativeTask.required).not.toContain("pausedByPerson");
    for (const verb of ["Turn", "Fork", "Resume"]) {
      const name = "NativeTask" + verb;
      expect(schemas[name].properties.byItself).toMatchObject(yes);
      expect(schemas[name].required).not.toContain("byItself");
      const route = spec.paths[`${prefix}/native-tasks/{taskId}/${verb.toLowerCase()}`];
      expect(route.post.requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/" + name);
    }
  }
});

test("the chat list and search document everyAgent and identify the agent of a hit", () => {
  const { paths } = generateFullOpenApiSpec();
  const list = paths["/api/v1/native-tasks"]!.get, search = paths["/api/v1/chats/search"]!.post;
  for (const operation of [list, search]) expect(operation).toMatchObject({
    parameters: expect.arrayContaining([expect.objectContaining({ name: "everyAgent", required: false, in: "query",
      schema: expect.objectContaining({ type: "string", enum: ["true"] }) })])
  });
  expect(search).toMatchObject({ responses: { 200: { content: { "application/json": { schema: { properties: { data: { properties: {
    hits: { items: { required: expect.arrayContaining(["agentId"]), properties: { agentId: { type: "string" } } } }
  } } } } } } } } });
});
