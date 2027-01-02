import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cgxBuildForApi, cgxInitForApi } from "../src/cgx/cgxApi.js";
import { cgxLatestGraphPath, cgxLatestPackPath, cgxSnapshotGraphDir } from "../src/cgx/cgxStore.js";
import { pendingActionPath, pendingPackagePath } from "../src/plugins/pluginStore.js";
import { enc, idLeadingTo, storeIdFixture } from "./helpers/storeIdFixture.js";

// An agent id or an approval id given to the graph, pack and pending plugin stores names one entry of that store. The
// ids that lead elsewhere are built from real folders, so this file holds none that could be pasted.
const fixture = storeIdFixture();
afterEach(() => fixture.cleanUp());

const agentsOf = (workspace: string, kind: "graphs" | "packs") => join(workspace, ".amc", "cgx", kind, "agents");
const pendingOf = (workspace: string) => join(workspace, ".amc", "plugins", "pending");

describe("graph, pack and pending plugin ids", () => {
  test("the graph and pack routes answer the same for an outside file that is readable, broken or missing", async () => {
    const f = await fixture.studio();
    cgxInitForApi(f.workspace);
    cgxBuildForApi({ workspace: f.workspace, scope: "agent", targetId: "default" });
    const honestGraph = await f.get("/cgx/graph/latest?scope=agent&targetId=default");
    const honestPack = await f.get("/cgx/pack/latest?agentId=default");
    expect(honestGraph.status, honestGraph.text).toBe(200);
    expect(JSON.parse(honestGraph.text)).toMatchObject({ scope: { type: "agent", id: "default" } });
    expect(honestPack.status, honestPack.text).toBe(200);
    expect(JSON.parse(honestPack.text)).not.toBeNull();
    copyFileSync(cgxLatestGraphPath(f.workspace, { type: "agent", id: "default" }), join(f.scratch, "latest.json"));
    copyFileSync(cgxLatestPackPath(f.workspace, "default"), join(f.scratch, "latest.pack.json"));
    const graph = `/cgx/graph/latest?scope=agent&targetId=${enc(idLeadingTo(agentsOf(f.workspace, "graphs"), f.scratch))}`;
    const pack = `/cgx/pack/latest?agentId=${enc(idLeadingTo(agentsOf(f.workspace, "packs"), f.scratch))}`;
    const missing = `/cgx/graph/latest?scope=agent&targetId=${enc(idLeadingTo(agentsOf(f.workspace, "graphs"), join(f.scratch, "nothing-here")))}`;
    const readable = [await f.get(graph), await f.get(pack)];
    writeFileSync(join(f.scratch, "latest.json"), "not json");
    for (const answer of [...readable, await f.get(graph), await f.get(missing)]) {
      expect(answer.status, answer.text).toBe(400);
      expect(JSON.parse(answer.text)).toMatchObject({ code: "BAD_INPUT" });
      expect(answer.text).not.toContain("scratch-outside");
    }
  }, 120_000);

  test("a plugin change is loaded only from the pending folder", async () => {
    const f = await fixture.studio();
    const id = idLeadingTo(pendingOf(f.workspace), join(f.scratch, "planted"));
    writeFileSync(join(f.scratch, "planted.json"), "{}");
    writeFileSync(join(f.scratch, "planted.amcplug"), "x");
    const executed = await f.post("/plugins/execute", { approvalRequestId: id });
    expect(executed.status, executed.text).toBe(400);
    expect(JSON.parse(executed.text)).toMatchObject({ code: "BAD_INPUT" });
    expect(readdirSync(f.scratch).sort()).toEqual(["planted.amcplug", "planted.json"]);
    const unknown = await f.get("/plugins/approvals/apprreq_0123456789abcdef0123456789abcdef");
    expect(unknown.status, unknown.text).toBe(200);
    expect(JSON.parse(unknown.text)).toMatchObject({ pending: null, approvalRequest: null, approvalDecisions: [] });
  }, 120_000);

  test("each builder keeps today's path for an ordinary id and refuses the store folder itself, a neighbour and an outside folder", () => {
    const { workspace, scratch } = fixture.workspace();
    const rel = (path: string) => relative(workspace, path).split(sep).join("/");
    for (const id of ["default", "agent.a_b", "a4-0123456789abcdef"]) {
      expect(rel(cgxLatestGraphPath(workspace, { type: "agent", id }))).toBe(`.amc/cgx/graphs/agents/${id}/latest.json`);
      expect(rel(cgxSnapshotGraphDir(workspace, { type: "agent", id }))).toBe(`.amc/cgx/snapshots/agents/${id}`);
      expect(rel(cgxLatestPackPath(workspace, id))).toBe(`.amc/cgx/packs/agents/${id}/latest.pack.json`);
    }
    expect(rel(cgxLatestGraphPath(workspace, { type: "workspace", id: "workspace" }))).toBe(".amc/cgx/graphs/workspace/latest.json");
    expect(rel(cgxSnapshotGraphDir(workspace, { type: "workspace", id: "workspace" }))).toBe(".amc/cgx/snapshots/workspace");
    expect(rel(pendingActionPath(workspace, "apprreq_01"))).toBe(".amc/plugins/pending/apprreq_01.json");
    expect(rel(pendingPackagePath(workspace, "apprreq_01"))).toBe(".amc/plugins/pending/apprreq_01.amcplug");
    const graphs = agentsOf(workspace, "graphs");
    for (const id of [".", idLeadingTo(graphs, join(dirname(graphs), "workspace")), idLeadingTo(graphs, scratch)]) {
      expect(() => cgxLatestGraphPath(workspace, { type: "agent", id }), id).toThrow(/^path escapes the context graph agents folder/);
      expect(() => cgxSnapshotGraphDir(workspace, { type: "agent", id }), id).toThrow(/^path escapes the context graph agents folder/);
      expect(() => cgxLatestPackPath(workspace, id), id).toThrow(/^path escapes the context pack agents folder/);
    }
    const outside = idLeadingTo(pendingOf(workspace), join(scratch, "planted"));
    expect(() => pendingActionPath(workspace, outside)).toThrow(/^path escapes the pending plugin changes folder/);
    expect(() => pendingPackagePath(workspace, outside)).toThrow(/^path escapes the pending plugin changes folder/);
    expect(existsSync(pendingOf(workspace)) ? readdirSync(pendingOf(workspace)) : []).toEqual([]);
  }, 120_000);
});
