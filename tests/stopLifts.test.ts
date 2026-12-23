/** Ending a stop of one agent: the route and the command do the same, once, and say what happened. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { freezeLiftCliAsync } from "../src/drift/driftCli.js";
import { activeFreezeStatus, createFreezeIncident } from "../src/drift/freezeEngine.js";
import { freezeAgentNow } from "../src/fleet/fleetActions.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as audit from "../src/ops/audit.js";
import { freezeFixture } from "./helpers/freezePublicationFixture.js";
import { callStops as call, freezePath } from "./helpers/stopRoutes.js";

const freeze = async (workspace: string, reason = "wrong file", person = "ann"): Promise<string> =>
  (await call(workspace, "POST", freezePath, { agentId: "default", reason }, person)).json.data.incidentId;
const lift = (workspace: string, incidentId: string, reason: string, person = "ann") =>
  call(workspace, "POST", freezePath + "/lift", { agentId: "default", incidentId, reason }, person);
function liftRows(workspace: string): { incidentId: string; liftedBy?: string; via: string }[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === "FLEET_AGENT_FREEZE_LIFTED").map(row => JSON.parse(row.payload_inline!));
  } finally { ledger.close(); }
}

test("a second lift is refused and the first person's signed words stay", async () => {
  const f = freezeFixture(), first = await freeze(f.workspace);
  expect((await lift(f.workspace, first, "checked by ann")).status).toBe(200);
  const signed = readFileSync(f.liftPath(first), "utf8");
  const later = await freeze(f.workspace, "again");
  const again = await lift(f.workspace, first, "words of bob", "bob");
  expect(again).toMatchObject({ status: 409, json: { code: "FREEZE_NOT_ACTIVE" } });
  expect(readFileSync(f.liftPath(first), "utf8")).toBe(signed);
  expect(activeFreezeStatus(f.workspace).incidentIds).toEqual([later]);
  expect(liftRows(f.workspace)).toHaveLength(1);
}, 60_000);

test("a damaged lift can still be replaced by a person", async () => {
  const f = freezeFixture(), id = await freeze(f.workspace);
  writeFileSync(f.liftPath(id), "{}");
  expect(activeFreezeStatus(f.workspace).active).toBe(true);
  expect((await lift(f.workspace, id, "checked")).status).toBe(200);
  expect(activeFreezeStatus(f.workspace).active).toBe(false);
}, 60_000);

test("the command ends every stop made by a person, names who did it and writes a row for each; a rule stays", async () => {
  const f = freezeFixture(), rule = createFreezeIncident(f.params());
  const ids = [(await freezeAgentNow({ workspace: f.workspace, agentId: "default", reason: "one", via: "cli" })).incidentId, await freeze(f.workspace, "two")];
  const result = await freezeLiftCliAsync({ workspace: f.workspace, agentId: "default", incidentId: ids[0]!, reason: "checked" });
  expect(new Set(result.liftedIds)).toEqual(new Set(ids));
  expect(activeFreezeStatus(f.workspace).incidentIds).toEqual([rule.incidentId]);
  for (const id of ids) expect(JSON.parse(readFileSync(f.liftPath(id), "utf8")).liftedBy).toMatch(/ \(at a terminal\)$/);
  expect(liftRows(f.workspace)).toEqual([0, 1].map(() => expect.objectContaining({ via: "cli", liftedBy: expect.stringContaining("at a terminal") })));
}, 60_000);

test("when a step after the lift fails, the answer says that stops ended", async () => {
  const f = freezeFixture(), id = await freeze(f.workspace);
  vi.spyOn(audit, "appendOpsAuditEvent").mockImplementation(() => { throw new Error("disk full"); });
  const answer = await lift(f.workspace, id, "checked");
  expect(answer).toMatchObject({ status: 503, json: { code: "FREEZE_LIFT_INCOMPLETE", error: expect.stringContaining("AMC ended 1 stop of this agent") } });
  expect(activeFreezeStatus(f.workspace).active).toBe(false);
}, 60_000);
