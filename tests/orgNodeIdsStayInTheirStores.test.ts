import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { getAgentPaths } from "../src/fleet/paths.js";
import { loadForecastTransformPlan } from "../src/forecast/forecastTransformPlan.js";
import { orgCommitmentPath } from "../src/org/orgCommitments.js";
import { orgInitCli } from "../src/org/orgCli.js";
import { createTransformPlan } from "../src/transformation/transformPlanner.js";
import { attestationPathById } from "../src/transformation/transformAttestations.js";
import { transformLatestPath, writeSignedTransformPlan } from "../src/transformation/transformTasks.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";
import { enc, filesUnder, idLeadingTo, storeIdFixture } from "./helpers/storeIdFixture.js";

// A node id given to the improvement plan and commitment stores names a folder inside that store. The ids that lead
// elsewhere are built from real folders, so this file holds none that could be pasted.
const fixture = storeIdFixture();
afterEach(() => fixture.cleanUp());

const plansOf = (workspace: string) => join(workspace, ".amc", "org", "transform");
const commitmentsOf = (workspace: string) => join(workspace, ".amc", "org", "commitments");
/** A signed plan for the default agent. A plan is made from a sealed run, so one is recorded first. */
function agentPlan(workspace: string): ReturnType<typeof createTransformPlan> {
  const now = Date.now();
  writeAnchoredRun(workspace, getAgentPaths(workspace, "default").runsDir, {
    agentId: "default", runId: "run_default", ts: now, windowStartTs: now - 14 * 86_400_000, windowEndTs: now, status: "VALID",
    integrityIndex: 0.95, trustLabel: "MEDIUM_TRUST", correlationRatio: 0.99, questionScores: [],
    layerScores: [{ layerName: "Strategic Agent Operations", avgFinalLevel: 2 }],
    evidenceTrustCoverage: { observed: 0.9, attested: 0.1, selfReported: 0 }
  });
  return createTransformPlan({ workspace, scope: { type: "AGENT", agentId: "default" }, to: "targets" });
}

describe("organization node ids", () => {
  test("the plan routes read and write only inside the plan store", async () => {
    const f = await fixture.studio();
    orgInitCli({ workspace: f.workspace, enterpriseName: "Example" });
    agentPlan(f.workspace);
    const latest = transformLatestPath(f.workspace, { type: "AGENT", agentId: "default" });
    copyFileSync(latest, join(f.scratch, "latest.json"));
    copyFileSync(`${latest}.sig`, join(f.scratch, "latest.json.sig"));
    const outside = `/org/nodes/${enc(idLeadingTo(plansOf(f.workspace), f.scratch))}/transform`;
    const answers = [
      await f.get(`${outside}/latest`),
      await f.get(`/org/nodes/${enc(idLeadingTo(plansOf(f.workspace), join(f.scratch, "nothing-here")))}/transform/latest`),
      await f.post(`${outside}/attest`, { taskId: "task-1", statement: "Checked." }, "AUDITOR"),
      await f.post(`${outside}/track`, {}, "OPERATOR")
    ];
    for (const answer of answers) {
      expect(answer.status, answer.text).toBe(400);
      expect(JSON.parse(answer.text)).toMatchObject({ code: "BAD_INPUT" });
      expect(answer.text).not.toContain("scratch-outside");
    }
    expect(readdirSync(f.scratch).sort()).toEqual(["latest.json", "latest.json.sig"]);
  }, 120_000);

  test("a commitment is written to and read from its node's folder, and the answer names no server path", async () => {
    const f = await fixture.studio();
    orgInitCli({ workspace: f.workspace, enterpriseName: "Example" });
    const made = await f.post("/org/commitments/generate", { nodeId: "enterprise" }, "OPERATOR");
    expect(made.status, made.text).toBe(200);
    const { commitId } = JSON.parse(made.text) as { commitId: string };
    const read = await f.get(`/org/commitments/enterprise/${commitId}`);
    expect(read.status, read.text).toBe(200);
    expect(JSON.parse(read.text)).toMatchObject({ nodeId: "enterprise", commitId, content: expect.stringContaining("Commitment") });
    expect(read.text).not.toContain(f.workspace);
    expect((await f.get("/org/commitments/enterprise/nothing-here")).status).toBe(404);

    writeFileSync(join(f.scratch, "planted.md"), "planted text");
    const outsideNode = await f.get(`/org/commitments/${enc(idLeadingTo(commitmentsOf(f.workspace), f.scratch))}/planted`);
    const outsideFile = await f.get(`/org/commitments/enterprise/${enc(idLeadingTo(join(commitmentsOf(f.workspace), "enterprise"), join(f.scratch, "planted")))}`);
    for (const answer of [outsideNode, outsideFile]) {
      expect(answer.status, answer.text).toBe(400);
      expect(answer.text).not.toContain("planted text");
    }
    const id = idLeadingTo(commitmentsOf(f.workspace), f.scratch);
    const node = await f.post("/org/nodes", { id, type: "TEAM", name: "Stored elsewhere", parentId: "enterprise" });
    expect(node.status, node.text).toBe(200);
    const generated = await f.post("/org/commitments/generate", { nodeId: id }, "OPERATOR");
    expect(generated.status, generated.text).toBe(400);
    expect(readdirSync(f.scratch)).toEqual(["planted.md"]);
  }, 120_000);

  test("the latest plan answers name files from the workspace folder, without the folder's own place on the server", async () => {
    const f = await fixture.studio();
    orgInitCli({ workspace: f.workspace, enterpriseName: "Example" });
    agentPlan(f.workspace);
    expect((await f.post("/org/nodes/enterprise/transform/plan", {}, "OPERATOR")).status).toBe(200);
    for (const path of ["/agents/default/transform/latest", "/org/nodes/enterprise/transform/latest"]) {
      const answer = await f.get(path);
      expect(answer.status, answer.text).toBe(200);
      expect(JSON.parse(answer.text)).toMatchObject({ signature: { valid: true, signatureExists: true, path: expect.stringMatching(/latest\.json$/), sigPath: expect.stringMatching(/latest\.json\.sig$/) } });
      expect(answer.text).not.toContain(f.workspace);
    }
    expect((await f.post("/org/nodes/enterprise/transform/track", {}, "OPERATOR")).status).toBe(200);
    expect((await f.post("/org/nodes/enterprise/transform/attest", { taskId: "task-1", statement: "Checked." }, "AUDITOR")).status).toBe(200);
  }, 120_000);

  test("each builder keeps today's path for a stored id and refuses one that leaves its store or names the store itself", () => {
    const { workspace, scratch } = fixture.workspace();
    const rel = (path: string) => relative(workspace, path).split(sep).join("/");
    for (const id of ["enterprise", "team.a_b", "Team A", "region:eu", "eu/team"]) {
      expect(rel(transformLatestPath(workspace, { type: "NODE", nodeId: id }))).toBe(`.amc/org/transform/${id}/latest.json`);
      expect(rel(attestationPathById(workspace, { type: "NODE", nodeId: id }, "att_1"))).toBe(`.amc/org/transform/${id}/attestations/att_1.json`);
      expect(rel(orgCommitmentPath(workspace, id, "commit_1"))).toBe(`.amc/org/commitments/${id}/commit_1.md`);
    }
    expect(rel(transformLatestPath(workspace, { type: "AGENT", agentId: "default" }))).toBe(".amc/agents/default/transform/latest.json");
    expect(rel(attestationPathById(workspace, { type: "AGENT", agentId: "default" }, "att_1"))).toBe(".amc/agents/default/transform/attestations/att_1.json");
    for (const id of [".", idLeadingTo(plansOf(workspace), dirname(plansOf(workspace))), idLeadingTo(plansOf(workspace), scratch)]) {
      expect(() => transformLatestPath(workspace, { type: "NODE", nodeId: id }), id).toThrow(/^path escapes the transform plans folder/);
      expect(() => attestationPathById(workspace, { type: "NODE", nodeId: id }, "att_1"), id).toThrow(/^path escapes the transform plans folder/);
      expect(() => loadForecastTransformPlan(workspace, { type: "NODE", id }), id).toThrow(/^path escapes the transform plans folder/);
      expect(() => orgCommitmentPath(workspace, id, "commit_1"), id).toThrow(/^path escapes the commitments folder/);
    }
    expect(() => orgCommitmentPath(workspace, "enterprise", join("nested", "commit_1"))).toThrow(/^path escapes the commitments folder/);
    expect(() => transformLatestPath(workspace, { type: "AGENT", agentId: idLeadingTo(join(workspace, ".amc", "agents"), scratch) })).toThrow(/^path escapes the agents folder/);
  }, 120_000);

  test("a plan whose own id is not a file name is not written", () => {
    const { workspace, scratch } = fixture.workspace();
    const { plan } = agentPlan(workspace);
    const plans = join(dirname(transformLatestPath(workspace, { type: "AGENT", agentId: "default" })), "plans");
    mkdirSync(plans, { recursive: true });
    const before = filesUnder(workspace);
    expect(() => writeSignedTransformPlan(workspace, { ...plan, planId: idLeadingTo(plans, join(scratch, "plan")) })).toThrow(/^path escapes the transform plans folder/);
    expect(readdirSync(scratch)).toEqual([]);
    expect(filesUnder(workspace)).toEqual(before);
  }, 120_000);
});
