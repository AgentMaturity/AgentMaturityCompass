import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleRecordRead, handleActionRead } from "../../src/api/evidenceRecordsRouter.js";
import { handleFleetRoute } from "../../src/api/fleetRouter.js";
import { handleMemoryRoute } from "../../src/api/memoryRouter.js";
import { createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { initActionPolicy } from "../../src/governor/actionPolicyEngine.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { SessionService } from "../../src/session/sessionService.js";
import { createSigningThrottle } from "../../src/studio/loginThrottle.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { asPerson, cleanupMemoryFixtures, episode, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";
import { callRoute } from "../helpers/routeCall.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
let workspace: string;
beforeEach(() => {
  asPerson();
  workspace = memoryWorkspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
}, LOADED_MS);
afterEach(() => {
  lockVault(workspace);
  cleanupMemoryFixtures();
});

test("record searches reject duplicate filters and bad cursors and only owners see account names", async () => {
  const ledger = openLedger(workspace), sessionId = randomUUID();
  let id: string;
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "amc" });
    id = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit", inline: true,
      payload: "Account updated", meta: { auditType: "USER_CHANGE", username: "fixture-person" } }).id;
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  const read = (suffix: string, role = "VIEWER") => callRoute(async (path, _method, req, res) =>
    handleRecordRead(path, req, res, workspace, new Set([role])), workspace, "GET", "/api/v1/evidence/records" + suffix);
  for (const suffix of ["?limit=0", "?limit=1&limit=2", "/%zz", "/a%2Fb", "/" + id + "?limit=1"])
    expect(await read(suffix)).toMatchObject({ status: 400, headers: { "Cache-Control": "no-store" } });
  expect(await read("?cursor=bad")).toMatchObject({ status: 400, json: { error: expect.stringContaining("newest records") } });
  expect(await read("/not-found")).toMatchObject({ status: 404, json: { error: "no such record in this workspace" } });
  expect((await read("/a/b")).handled).toBe(false);
  expect((await read("?q=fixture-person")).json?.data.records).toEqual([]);
  expect((await read("/" + id)).body).not.toContain("fixture-person");
  expect((await read("?q=fixture-person", "OWNER")).json?.data.records).toContainEqual(expect.objectContaining({ id }));
  expect(await read("/" + id + "/check")).toMatchObject({ status: 200, json: { data: { seal: "fits", text: "fits", keyPinned: true } } });
}, LOADED_MS);

test("an empty action list belongs to a verified chat, not to a missing or mismatched session", async () => {
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "example", compositionDigest: "fixture", policyDigest: "policy" });
  session.close({ reason: "finished" });
  const read = (id: string, query = "") => callRoute((path, _method, req, res) =>
    handleActionRead(path, req, res, workspace), workspace, "GET", "/api/v1/evidence/sessions/" + id + "/actions" + query);
  expect(await read("bad")).toMatchObject({ status: 400 });
  expect(await read(session.sessionId, "?agentId=x&agentId=y")).toMatchObject({ status: 400 });
  expect(await read(session.sessionId, "?agentId=other")).toMatchObject({ status: 404 });
  expect(await read(randomUUID())).toMatchObject({ status: 404 });
  expect(await read(session.sessionId)).toMatchObject({ status: 200, headers: { "Cache-Control": "no-store" }, json: { data: { actions: [] } } });
}, LOADED_MS);

test("memory review binds the owner password and note digest, and withdrawal binds the review event", async () => {
  initActionPolicy(workspace);
  const password = randomUUID();
  const { owner } = initUsersConfig({ workspace, username: "note-owner", password });
  const { token } = createSession({ workspace, user: owner });
  const signingThrottle = createSigningThrottle();
  const path = "/api/v1/memory";
  const request = (method: string, suffix: string, body?: unknown, current = true) =>
    callRoute((url, verb, req, res) => {
      req.headers.cookie = "amc_session=" + token;
      Object.assign(req, { socket: { localAddress: "127.0.0.1" } });
      return handleMemoryRoute(url, verb, req, res, workspace, owner.userId, () => current, {
        req, workspace, signingThrottle, trustForwarded: false, clientIp: "127.0.0.1",
        auth: { userId: owner.userId, agentId: null, sessionAuthSource: "LOCAL_USER", isAdmin: false }
      });
    }, workspace, method, path + suffix, body);
  const get = (suffix = "") => request("GET", suffix);
  const review = (body: unknown) => request("POST", "/review", body);
  const remove = (body: unknown) => request("DELETE", "", body);
  expect(await callRoute(handleMemoryRoute, workspace, "POST", path + "/review", {})).toMatchObject({ status: 403 });
  expect(await callRoute(handleMemoryRoute, workspace, "DELETE", path, {})).toMatchObject({ status: 403 });
  expect(await get("?agentId=Bad")).toMatchObject({ status: 400 });
  expect(await review({})).toMatchObject({ status: 400 });
  expect(await request("POST", "/reasoning/writeback", {})).toMatchObject({ status: 400 });
  const result = await request("POST", "/reasoning/writeback", { episode: episode(workspace, "writing").episodeId,
    summary: "Check the violet receipt", allowedConsumers: ["native", "studio"] });
  expect(result.status).toBe(201);
  const { memoryId, itemSha256 } = result.json?.data.items[0] as { memoryId: string; itemSha256: string };
  const decision = { agentId: "default", memoryId, itemSha256, password, decision: "accept" };
  expect(await get()).toMatchObject({ json: { data: { items: [] } } });
  expect(await get("/reasoning?consumer=native")).toMatchObject({ status: 400 });
  expect(await get("/reasoning/receipts?limit=0")).toMatchObject({ json: { data: { total: 1 } } });
  expect(await get("/reasoning/" + memoryId)).toMatchObject({ json: { data: { memoryId } } });
  expect(await get("/reasoning/absent")).toMatchObject({ status: 404 });
  expect(await review({ ...decision, password: randomUUID() })).toMatchObject({ status: 403, json: { code: "PASSWORD_REFUSED" } });
  expect(await review({ ...decision, itemSha256: "0".repeat(64) })).toMatchObject({ status: 409, json: { code: "MEMORY_CHANGED" } });
  expect((await request("POST", "/review", decision, false)).body).toBe("");
  const approved = await review(decision);
  expect(approved).toMatchObject({ status: 200, json: { data: { memoryId, decision: "accept" } } });
  const reviewEventId = approved.json?.data.auditEventId as string;
  for (const suffix of ["/reasoning", "/reasoning?redacted=false&limit=0"])
    expect((await get(suffix)).json?.data.items).toContainEqual(expect.objectContaining({ memoryId }));
  expect(await remove({ memoryId })).toMatchObject({ status: 400 });
  expect(await remove({ memoryId, reviewEventId: randomUUID() })).toMatchObject({ status: 409 });
  const listing = await get();
  expect(listing.json?.data.items).toMatchObject([{ memoryId, reviewEventId }]);
  expect(listing.body).not.toContain("violet");
  expect(await remove({ memoryId, reviewEventId })).toMatchObject({ status: 200, json: { data: { refreshed: true } } });
  expect((await get()).json?.data.items).toEqual([]);
}, LOADED_MS);

test("light fleet inventory omits cost and rejects spreadsheet options", async () => {
  const read = (extra: string) => callRoute(handleFleetRoute, workspace, "GET", "/api/v1/fleet/inventory?light=1" + extra);
  expect(await read("&format=csv")).toMatchObject({ status: 400, json: { code: "INVALID_INVENTORY_QUERY" } });
  const result = await read("");
  expect(result.status).toBe(200);
  expect(result.json?.data.agents.length).toBeGreaterThan(0);
  expect(result.json?.data).not.toHaveProperty("costByOwner");
  for (const row of result.json?.data.agents) expect(row).not.toHaveProperty("cost");
}, LOADED_MS);
