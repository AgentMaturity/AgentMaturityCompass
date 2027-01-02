import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import YAML from "yaml";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { closeProductDb } from "../src/product/productDb.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { fixtureSessionCookie } from "./helpers/ownerFactor.js";

type ResponseSpec = { content: { "application/json": { schema: object } } };
type PublicSpec = { components: object; paths: Record<string, { get: { responses: Record<string, ResponseSpec> } }> };
const spec = YAML.parse(readFileSync("website/openapi.yaml", "utf8")) as PublicSpec;
const ajv = new Ajv2020({ strict: false, validateFormats: false });
const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-read-contracts-")));
let studio: Awaited<ReturnType<typeof startStudioApiServer>>;
let owner: string, viewer: string;
const admin = randomUUID();

beforeAll(async () => {
  vi.stubEnv("AMC_PRODUCT_DB_PATH", join(root, "queues.db"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initApprovalPolicy(root);
  const password = randomUUID(), other = randomUUID();
  initUsersConfig({ workspace: root, username: "owner", password });
  addUser({ workspace: root, username: "reader", password: other, roles: ["VIEWER"] });
  studio = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token: admin });
  owner = await fixtureSessionCookie(root, studio.url, "owner", password);
  viewer = await fixtureSessionCookie(root, studio.url, "reader", other);
}, 60_000);
afterAll(async () => {
  await studio?.close();
  closeProductDb();
  vi.unstubAllEnvs();
  lockVault(root);
  rmSync(root, { recursive: true, force: true });
});

test("Studio counts local page reads separately from writes and other clients", async () => {
  const quota = async (headers: Record<string, string>, method = "GET") => {
    const reply = await fetch(studio.url + "/api/v1/runtime/kill-switch", { headers, method });
    await reply.arrayBuffer();
    return [reply.status, Number(reply.headers.get("x-ratelimit-limit")), Number(reply.headers.get("x-ratelimit-remaining"))];
  };
  expect(await quota({ cookie: owner })).toEqual([200, 1800, 1799]);
  expect(await quota({ cookie: viewer })).toEqual([200, 1800, 1799]);
  expect(await quota({})).toEqual([401, 240, 239]);
  expect(await quota({ "x-amc-admin-token": admin })).toEqual([200, 600, 599]);
  expect(await quota({ cookie: owner, forwarded: "for=127.0.0.1" })).toEqual([200, 600, 599]);
  expect(await quota({ cookie: viewer, "x-forwarded-for": "127.0.0.1" })).toEqual([200, 240, 239]);
  expect((await quota({ cookie: owner, origin: studio.url }, "POST")).slice(1)).toEqual([600, 598]);
  expect(await quota({ cookie: owner })).toEqual([200, 1800, 1798]);
});

test.each([
  "/onboarding/status", "/approvals/requests", "/v1/tools/list", "/v1/enforce/resources/status",
  "/v1/policy/controls", "/v1/watch/hooks/{provider}/health", "/v1/watch/hook-actions/{actionId}",
  "/v1/a4/examples/{id}"
])("Studio returns the published response for GET %s", async path => {
  const restricted = path.includes("/examples/");
  const route = path.replace("{provider}", "codex").replace("{actionId}", "sample").replace("{id}", randomUUID());
  const response = await fetch(studio.url + (path.startsWith("/v1/") ? "/api" : "") + route,
    { headers: { cookie: restricted ? viewer : owner } });
  expect(response.status).toBe(restricted ? 403 : 200);
  const body: unknown = await response.json();
  if (restricted) expect(body).toEqual({ error: "requires role: OWNER" });
  const schema = spec.paths[path]!.get.responses[String(response.status)]!.content["application/json"].schema;
  const accepts = ajv.compile({ components: spec.components, ...schema });
  expect(accepts(body), JSON.stringify(accepts.errors)).toBe(true);
  expect(accepts({})).toBe(false);
  if (restricted) expect(accepts({ error: "Other message" })).toBe(false);
});

test.each([
  "/v1/fleet/lifecycle/{selector}", "/v1/strategy/runs/{selector}", "/v1/evidence/trace-indexes/{selector}",
  "/v1/fixer/rca/{selector}", "/v1/memory/reasoning/{selector}", "/v1/product/portal/{jobId}",
  "/v1/config/logs", "/v1/adapters/detect"
])("GET %s documents a missing record or refused read", async path => {
  const missing = path.includes("{");
  const route = path.replace(/\{(selector|jobId)\}/, randomUUID());
  const response = await fetch(studio.url + "/api" + route, { headers: { cookie: missing ? owner : viewer } });
  expect(response.status).toBe(missing ? 404 : 403);
  expect(spec.paths[path]!.get.responses[String(response.status)]).toBeDefined();
  await response.body?.cancel();
});
