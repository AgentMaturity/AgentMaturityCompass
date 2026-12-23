import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { handleKillSwitchRoute } from "../src/api/runtimeRouter.js";
import { handleFleetRoute } from "../src/api/fleetRouter.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { activeFreezeStatus, createFreezeIncident, liftFreeze } from "../src/drift/freezeEngine.js";
import { FLEET_AGENT_FROZEN } from "../src/fleet/fleetActions.js";
import { openLedger } from "../src/ledger/ledger.js";
import { freezeFixture } from "./helpers/freezePublicationFixture.js";

function call(workspace: string, method: string, path: string, body: unknown, principal?: string) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  Object.assign(req, { method, url: path, headers: { "content-type": "application/json" } });
  const out = { status: 0, body: "" };
  const fake = { headersSent: false, writeHead(status: number) { out.status = status; fake.headersSent = true; return fake; }, end(text?: string) { out.body = text ?? ""; } };
  const res = fake as unknown as ServerResponse;
  const route = path.split("?")[0]!;
  const action = route.includes("/runtime/") ? handleKillSwitchRoute(route, method, req, res, workspace, principal)
    : handleFleetRoute(route, method, req, res, workspace, () => true, principal);
  return action.then((handled) => ({ handled, ...out, json: out.body ? JSON.parse(out.body) : null }));
}

describe("freeze now", () => {
  test("the freeze route is an OWNER write; the inventory is a read for every signed-in person", () => {
    expect(resolveApiRolePolicy("/api/v1/fleet/freeze", "POST").roles).toEqual(["OWNER"]);
    expect(resolveApiRolePolicy("/api/v1/fleet/inventory", "GET").roles).toContain("VIEWER");
  });

  test("a GET never freezes, a request with no named person is refused, and a freeze writes a signed incident and an audit row", async () => {
    const f = freezeFixture();
    const get = await call(f.workspace, "GET", "/api/v1/fleet/freeze?agentId=default&reason=x", undefined, "owner-a");
    expect(get.handled).toBe(false);
    const anonymous = await call(f.workspace, "POST", "/api/v1/fleet/freeze", { agentId: "default", reason: "refunds" });
    expect(anonymous.status).toBe(403);
    expect(activeFreezeStatus(f.workspace, "default").active).toBe(false);

    const frozen = await call(f.workspace, "POST", "/api/v1/fleet/freeze", { agentId: "default", reason: "unexpected refunds" }, "owner-a");
    expect(frozen.status, frozen.body).toBe(201);
    expect(frozen.json.data.scope).toContain("stops only calls that are routed through AMC");
    expect(frozen.json.data.lift).toContain("amc freeze lift");
    const status = activeFreezeStatus(f.workspace, "default");
    expect(status.active).toBe(true);
    expect(status.incidentIds).toContain(frozen.json.data.incidentId);

    const ledger = openLedger(f.workspace, { readonly: true });
    try {
      const row = ledger.getAllEvents().find((event) => event.id === frozen.json.data.auditEventId)!;
      expect(JSON.parse(row.meta_json)).toMatchObject({ auditType: FLEET_AGENT_FROZEN, agentId: "default" });
      expect(JSON.parse(row.payload_inline!)).toMatchObject({ frozenBy: "owner-a", via: "studio", reason: "unexpected refunds", incidentId: frozen.json.data.incidentId });
    } finally { ledger.close(); }
  }, 60_000);

  test("one lift ends both manual stops, names the person and leaves a signed rule in force", async () => {
    const f = freezeFixture();
    const rule = createFreezeIncident(f.params());
    const path = "/api/v1/fleet/freeze";
    const stop = { agentId: "default", reason: "review expenses" };
    const first = (await call(f.workspace, "POST", path, stop, "ann")).json.data.incidentId;
    const second = (await call(f.workspace, "POST", path, stop, "bob")).json.data.incidentId;
    const status = (await call(f.workspace, "GET", path + "/status?agentId=default", undefined)).json.data;
    const entry = { incidentId: first, frozenBy: "ann", reason: "review expenses", createdTs: expect.any(Number) };
    expect(status.incidents).toContainEqual(entry);
    expect(status.incidents).toContainEqual({ incidentId: rule.incidentId, reason: rule.freeze.reason, createdTs: rule.createdTs });
    const inventory = (await call(f.workspace, "GET", "/api/v1/fleet/inventory", undefined)).json.data;
    expect(inventory.agents[0].freeze.incidents).toContainEqual(entry);
    const answer = await call(f.workspace, "POST", path + "/lift", { ...stop, incidentId: first }, "cam");
    expect(answer.status).toBe(200);
    for (const id of [first, second]) {
      expect(JSON.parse(readFileSync(f.liftPath(id), "utf8"))).toMatchObject({ liftedBy: "cam", reason: "Lifted by cam: review expenses" });
    }
    expect(activeFreezeStatus(f.workspace).incidentIds).toEqual([rule.incidentId]);
    const ledger = openLedger(f.workspace, { readonly: true });
    try {
      const lifts = ledger.getAllEvents().filter(event => JSON.parse(event.meta_json).auditType === "FLEET_AGENT_FREEZE_LIFTED");
      expect(lifts.map(event => JSON.parse(event.payload_inline!).liftedBy)).toEqual(["cam", "cam"]);
    } finally { ledger.close(); }
    liftFreeze({ workspace: f.workspace, incidentId: rule.incidentId, reason: "legacy" });
    expect(activeFreezeStatus(f.workspace).active).toBe(false);
  }, 60_000);

  test("only owners lift, and refusals and past stops are readable", async () => {
    const f = freezeFixture(), path = "/api/v1/runtime/kill-switch", release = path + "/release";
    const post = (url: string, body: unknown) => call(f.workspace, "POST", url, body, "ann");
    for (const url of [release, "/api/v1/fleet/freeze/lift"]) expect(resolveApiRolePolicy(url, "POST").roles).toEqual(["OWNER"]);
    expect(await post("/api/v1/fleet/freeze/lift", { agentId: "default", incidentId: "missing", reason: "check" }))
      .toMatchObject({ status: 404, json: { code: "FREEZE_NOT_FOUND" } });
    expect((await post(path, { mode: "stop_all", reason: " " })).json.code).toBe("KILL_REASON_REQUIRED");
    const stop = (await post(path, { mode: "stop_all", reason: "check", incidentId: "report" })).json.data;
    const body = { killId: stop.killId, incidentId: "report", reason: "ready" };
    expect((await post(release, { ...body, incidentId: "other" })).json.code).toBe("KILL_REPORT_MISMATCH");
    for (const reason of [" ", "x".repeat(501), "bad\u0000text", "sk-" + "x".repeat(28)]) expect((await post(release, { ...body, reason })).status).toBe(400);
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect((await post(release, body)).json.code).toBe("KILL_NOT_SIGNED");
    vi.stubEnv("AMC_NO_SIGN", "0");
    vi.stubEnv("CLAUDECODE", "1");
    expect((await post(release, body)).status).toBe(403);
    vi.stubEnv("CLAUDECODE", "");
    expect((await post(release, body)).status).toBe(201);
    expect((await post(release, body)).json.code).toBe("KILL_NOT_ACTIVE");
    const past = await call(f.workspace, "GET", path + "?ended=20", undefined, "ann");
    expect(past.json.data.ended).toMatchObject([{ killId: stop.killId, releaseReason: "ready" }]);
  }, 60_000);

  test("an agent that is not registered is not frozen", async () => {
    const f = freezeFixture();
    const result = await call(f.workspace, "POST", "/api/v1/fleet/freeze", { agentId: "../other", reason: "x" }, "owner-a");
    expect(result.status).toBe(400);
    expect(result.json.error).toContain("is not registered");
  }, 60_000);
});
