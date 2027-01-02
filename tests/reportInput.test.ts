/** Reports: wrong values are refused in words, and a stored report never answers as a failure. */
import { expect, test, vi } from "vitest";
import { createIncidentStore } from "../src/incidents/incidentStore.js";
import * as reportPeople from "../src/incidents/reportPeople.js";
import { openLedger } from "../src/ledger/ledger.js";
import { freezeFixture } from "./helpers/freezePublicationFixture.js";
import { callStops as call, reportPath } from "./helpers/stopRoutes.js";

test("a wrong kind of value is refused in words and stores nothing", async () => {
  const f = freezeFixture();
  for (const body of [{ title: "x", agentId: {} }, { title: "x", agentId: 5 }, { title: "x", agentId: " " }, { title: "x", description: [] },
    { title: "x", severity: 3 }, { title: "x".repeat(501) }, { title: "x", description: "x".repeat(20_001) }]) {
    expect(await call(f.workspace, "POST", reportPath, body)).toMatchObject({ status: 400, json: { code: "INCIDENT_INVALID" } });
  }
  expect((await call(f.workspace, "GET", reportPath + "?agent=*", undefined)).json.data.count).toBe(0);
  const made = (await call(f.workspace, "POST", reportPath, { title: "Refunds" })).json.data;
  for (const body of [{ evidenceId: {} }, { resolution: "x".repeat(20_001) }]) {
    expect(await call(f.workspace, "PATCH", reportPath + "/" + made.incidentId, body)).toMatchObject({ status: 400, json: { code: "INCIDENT_INVALID" } });
  }
}, 60_000);

test("the list over all agents reads the states of more reports than SQLite takes as single values", () => {
  const f = freezeFixture(), ledger = openLedger(f.workspace);
  try {
    const store = createIncidentStore(ledger.db);
    store.initTables();
    expect(store.getLatestIncidentStates(Array.from({ length: 40_000 }, (_, i) => `report-${i}`)).size).toBe(0);
  } finally { ledger.close(); }
}, 60_000);

test("a report that is stored answers so, even when the person's name could not be recorded", async () => {
  const f = freezeFixture();
  vi.spyOn(reportPeople, "recordReportActor").mockImplementation(() => { throw new Error("disk full"); });
  const made = await call(f.workspace, "POST", reportPath, { title: "Refunds" });
  expect(made.status).toBe(201);
  expect(made.json.data).not.toHaveProperty("openedBy");
  const closed = await call(f.workspace, "PATCH", reportPath + "/" + made.json.data.incidentId, { resolution: "A wrong rate." });
  expect(closed).toMatchObject({ status: 200, json: { data: { state: "RESOLVED" } } });
}, 60_000);
