import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { initCasebook, loadCase, loadCasebook } from "../src/casebooks/casebookStore.js";
import { loadLesson } from "../src/corrections/lessonStore.js";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import { createHandoffPacket, handoffFilePath, loadHandoffPacket, removeHandoffPacket } from "../src/fleet/handoffPacket.js";
import { createDag, loadDag } from "../src/fleet/orchestrationDag.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { loadOutcomeReport } from "../src/outcomes/outcomeReport.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { filesUnder, idLeadingTo, storeIdFixture } from "./helpers/storeIdFixture.js";

// Pauses, casebooks, handoffs, call graphs, lessons and outcome reports are files in a folder of their own. The ids that
// lead elsewhere are built from real folders, so this file holds none that could be pasted.
const fixture = storeIdFixture();
beforeEach(() => clearAgentMarkersForTest());
afterEach(() => fixture.cleanUp());

describe("a pause", () => {
  test("is lifted by the id of its incident, and both lift routes find nothing under any other id", async () => {
    const f = await fixture.studio();
    const pause = () => createFreezeIncident({ workspace: f.workspace, agentId: "default", ruleId: "drop", previousRunId: "r1", currentRunId: "r2",
      deltas: { overallDrop: 1, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 0 }, actionClasses: ["WRITE_LOW"], reason: "scores fell" }).incidentId;
    const incidents = join(getAgentPaths(f.workspace, "default").rootDir, "incidents");
    for (const route of ["/api/v1/fleet/freeze/lift", "/api/v1/drift/freeze/lift"]) {
      const incidentId = pause();
      copyFileSync(join(incidents, `${incidentId}.json`), join(f.scratch, "copy.json"));
      const refused = await f.post(route, { agentId: "default", incidentId: idLeadingTo(incidents, join(f.scratch, "copy")), reason: "checked" });
      expect([refused.status, JSON.parse(refused.text).code], refused.text).toEqual([404, "FREEZE_NOT_FOUND"]);
      expect(filesUnder(f.scratch)).toEqual(["copy.json"]);
      const lifted = await f.post(route, { agentId: "default", incidentId, reason: "checked" });
      expect(lifted.status, lifted.text).toBe(200);
      expect(existsSync(join(incidents, `${incidentId}.lift.json`))).toBe(true);
    }
  }, 180_000);
});

describe("records a person names on the command line", () => {
  test("open by their own id and by no other", () => {
    const { workspace, scratch } = fixture.workspace();
    const amc = (...parts: string[]) => join(workspace, ".amc", ...parts);
    const agent = getAgentPaths(workspace, "default").rootDir;

    const packet = createHandoffPacket(workspace, { fromAgentId: "a", toAgentId: "b", goal: "g" });
    expect(loadHandoffPacket(workspace, packet.packetId).packetId).toBe(packet.packetId);
    copyFileSync(handoffFilePath(workspace, packet.packetId), join(scratch, "made.json"));
    const dag = createDag(workspace, "fleet");
    expect(loadDag(workspace, dag.dagId).dagId).toBe(dag.dagId);
    expect(initCasebook(workspace, "default", "team.cases").casebookId).toBe("team.cases");
    expect(loadCase(workspace, "team.cases", "case_1", "default").caseId).toBe("case_1");
    expect(loadLesson(workspace, "les_none")).toBeNull();
    const reports = join(agent, "outcomes", "reports");
    mkdirSync(reports, { recursive: true });
    copyFileSync(join(scratch, "made.json"), join(reports, "out_1.json"));
    expect(loadOutcomeReport(workspace, "default", "out_1.json")).toEqual(loadOutcomeReport(workspace, "default", "out_1"));

    const outside = join(scratch, "made");
    const refusals: Array<[place: string, read: () => unknown]> = [
      ["handoffs", () => loadHandoffPacket(workspace, idLeadingTo(amc("handoffs"), outside))],
      ["handoffs", () => removeHandoffPacket(workspace, idLeadingTo(amc("handoffs"), outside))],
      ["call graphs", () => loadDag(workspace, idLeadingTo(amc("dags"), outside))],
      ["casebooks", () => loadCasebook(workspace, idLeadingTo(join(agent, "casebooks"), scratch), "default")],
      ["cases", () => loadCase(workspace, "team.cases", idLeadingTo(join(agent, "casebooks", "team.cases", "cases"), outside), "default")],
      ["lessons", () => loadLesson(workspace, idLeadingTo(amc("corrections", "lessons"), outside))],
      ["outcome reports", () => loadOutcomeReport(workspace, "default", idLeadingTo(reports, outside))]
    ];
    for (const [place, read] of refusals) expect(read).toThrow(new RegExp(`^path escapes the ${place} folder`));
    expect(filesUnder(scratch)).toEqual(["made.json"]);
  }, 120_000);
});
