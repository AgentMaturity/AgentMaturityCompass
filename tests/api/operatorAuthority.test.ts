/** /api/v1/operator over real HTTP: who may write, what a lost sign-in does, and what a refusal says. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleOperatorRoute, type OperatorRouteDeps } from "../../src/api/operatorRouter.js";
import type { ApiRouteContext } from "../../src/api/index.js";
import { signAmcConfig } from "../../src/config/amcConfigSignature.js";
import { lockVault, unlockVault } from "../../src/vault/vault.js";
import { initWorkspace, loadAMCConfig, saveAMCConfig } from "../../src/workspace.js";

const LOADED_MS = 120_000;
const DIGEST = "sha256:" + "0".repeat(64);
let workspace: string;

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-operator-authority-")));
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "operator-authority-fixture");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  unlockVault(workspace);
}, LOADED_MS);
afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

interface Answer { status: number; type: string | null; text: string; json: () => { code?: string; error?: string; data?: Record<string, unknown> } }

async function ask(path: string, body?: unknown, context: Partial<ApiRouteContext> = {}, deps?: OperatorRouteDeps): Promise<Answer> {
  const server = createServer((req, res) => {
    void handleOperatorRoute(req.url!.split("?")[0]!, req.method!, req, res, { workspace, principal: "ann", ...context }, deps)
      .then(handled => { if (!handled) res.writeHead(418).end("not mine"); });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, body === undefined ? {} : {
      method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, type: response.headers.get("content-type"), text, json: () => JSON.parse(text) as ReturnType<Answer["json"]> };
  } finally { await new Promise<void>(done => server.close(() => done())); }
}

const PLAN = "/api/v1/operator/plans", TIMING = "/api/v1/operator/review-timing";
const packet = { planDigest: DIGEST, window: { fromTs: 0, toTs: 1 }, formats: ["json"] };
const started = { event: "review_session_started", noticeAccepted: true, packetId: "rp_1" };

test("a plan write or a timing event stops when the sign-in that began it is no longer current", async () => {
  for (const [path, body] of [[PLAN + "/activate", { planDigest: DIGEST }], ["/api/v1/operator/review-packets", packet], [TIMING + "/events", started]] as const) {
    const answer = await ask(path, body, { revalidateAuthority: () => false });
    expect([path, answer.status, answer.json().code]).toEqual([path, 401, "AUTHORITY_CHANGED"]);
  }
  // With a sign-in that is still current the same requests are judged on what they ask for.
  expect((await ask(PLAN + "/activate", { planDigest: DIGEST }, { revalidateAuthority: () => true })).json().code).toBe("PLAN_NOT_FOUND");
}, LOADED_MS);

test("a write without a named person is refused", async () => {
  for (const [path, body] of [[PLAN + "/activate", { planDigest: DIGEST }], [TIMING + "/events", started]] as const) {
    const answer = await ask(path, body, { principal: undefined });
    expect([path, answer.status, answer.json().code]).toEqual([path, 403, "PRINCIPAL_REQUIRED"]);
  }
}, LOADED_MS);

test("plans are listed with their sources and two unknown plans cannot be compared", async () => {
  const list = await ask(PLAN, undefined, {}, { planSources: { empty: () => [] } });
  expect(list.status).toBe(200);
  expect(list.json().data).toMatchObject({ plans: [], sources: expect.anything() });
  for (const query of ["", `?from=${DIGEST}`, `?from=${DIGEST}&to=sha256:12`, `?from=x&to=${DIGEST}`])
    expect((await ask(PLAN + "/diff" + query)).json()).toMatchObject({ code: "QUERY_INVALID" });
  const unknown = await ask(`${PLAN}/diff?from=${DIGEST}&to=${DIGEST}`);
  expect([unknown.status, unknown.json().code]).toEqual([404, "PLAN_NOT_FOUND"]);
}, LOADED_MS);

test("review timing is off until a signed setting turns it on, and then exports what was recorded in the asked time", async () => {
  expect((await ask(TIMING + "/status")).json().data).toMatchObject({ enabled: false, notice: expect.stringContaining("pseudonym") });
  const off = await ask(TIMING + "/events", started);
  expect([off.status, off.json().code]).toEqual([409, "REVIEW_TIMING_DISABLED"]);

  saveAMCConfig(workspace, { ...loadAMCConfig(workspace), operator: { reviewTiming: { enabled: true } } });
  signAmcConfig(workspace);
  const first = await ask(TIMING + "/events", started);
  expect(first.status).toBe(201);
  const sessionId = first.json().data!.sessionId as string;
  expect((await ask(TIMING + "/events", { event: "review_item_decided", sessionId, itemId: "item-1", decision: "confirmed", activeSeconds: 4 })).status).toBe(201);
  // Another person cannot add to it.
  expect((await ask(TIMING + "/events", { event: "review_item_opened", sessionId, itemId: "item-2" }, { principal: "bob" })).json().code).toBe("REVIEW_SESSION_NOT_FOUND");

  const all = await ask(TIMING + "/export");
  expect(all.type).toContain("text/csv");
  expect(all.text).toContain(`${sessionId},`);
  expect(all.text).not.toContain("ann");
  for (const query of ["?to=1000", "?to=1970-01-02T00:00:00Z"]) expect((await ask(TIMING + "/export" + query)).text.trim().split("\n")).toHaveLength(1);
  const bad = await ask(TIMING + "/export?from=yesterday");
  expect([bad.status, bad.json()]).toMatchObject([400, { code: "QUERY_INVALID", error: "from is not a time" }]);
}, LOADED_MS);

test("a bad body, an unknown address and a failure inside AMC each get their own answer", async () => {
  expect(await ask(PLAN + "/activate", "{")).toMatchObject({ status: 400 });
  expect((await ask(PLAN + "/activate", { planDigest: "sha256:12" })).json().code).toBe("BODY_INVALID");
  for (const path of ["/api/v1/operator", "/api/v1/operator/unknown"]) expect((await ask(path)).json().code).toBe("OPERATOR_ROUTE_NOT_FOUND");
  expect((await ask("/api/v1/operators")).status).toBe(418);

  const broken = await ask(PLAN, undefined, {}, { get planSources(): never { throw new Error("/private/secret-path"); } });
  expect(broken.status).toBe(500);
  expect(broken.json().code).toBe("OPERATOR_INTERNAL");
  expect(broken.text).not.toContain("secret-path");
}, LOADED_MS);
