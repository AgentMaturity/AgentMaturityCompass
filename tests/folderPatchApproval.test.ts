import { sha256Hex } from "../src/utils/hash.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { initWorkspace } from "../src/workspace.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { agentCall, STARTED_IT, OWNER_ONE } from "./helpers/agentCall.js";

let workspace: string;
const path = "workspace/output/note.txt";
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "patch-approval-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, startingRules: true });
  const config = defaultToolsConfig();
  config.tools.allowedTools = config.tools.allowedTools.filter(t => ["fs.read", "fs.write", "fs.edit", "apply_patch"].includes(t.name));
  initToolsConfig(workspace, config);
  mkdirSync(join(workspace, "workspace/output"), { recursive: true });
});
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs(); });
const patch = (body: string) => ({ patch: "*** Begin Patch\n" + body + "\n*** End Patch" });
const request = () => listApprovalRequests({ workspace })[0];

test.each(["*** Delete File: " + path, "*** Update File: " + path + "\n*** Move to: workspace/output/other.txt"])(
  "even accept-edits asks under WRITE_HIGH for %s", async section => {
    writeFileSync(join(workspace, path), "keep");
    const call = await agentCall({ workspace, readFirst: path, tool: "apply_patch", approvalMode: "accept-edits",
      args: patch("*** Add File: workspace/output/new.txt\n+first\n" + section), voters: [STARTED_IT, OWNER_ONE] });
    expect(call.asked, call.content).toEqual(["apply_patch"]);
    expect(request()).toMatchObject({ actionClass: "WRITE_HIGH", requiredApprovals: 2, requireDistinctUsers: true,
      authorizationIntent: { actionClass: "WRITE_HIGH" } });
    expect(request()?.files).toEqual([
      { op: "create", path: "workspace/output/new.txt", beforeSha256: null },
      { op: "delete", path, beforeSha256: sha256Hex("keep") },
      ...(section.includes("Move to") ? [{ op: "create", path: "workspace/output/other.txt", beforeSha256: null }] : [])
    ]);
    expect(call.refusedVotes).toHaveLength(1);
    expect(readFileSync(join(workspace, path), "utf8")).toBe("keep");
    expect(existsSync(join(workspace, "workspace/output/new.txt"))).toBe(false);
  });

test("adding a file stays WRITE_LOW and one approval executes it", async () => {
  const call = await agentCall({ workspace, tool: "apply_patch", args: patch("*** Add File: " + path + "\n+hello"), voters: [STARTED_IT] });
  expect(call.outcome, call.content).toBe("OK");
  expect(request()).toMatchObject({ actionClass: "WRITE_LOW", requiredApprovals: 1 });
  expect(readFileSync(join(workspace, path), "utf8")).toBe("hello\n");
});

const races = ["fs.write", "fs.edit", "apply_patch"].flatMap(tool => ["before", "after"].map(when => ({ tool, when })));
test.each(races)("$tool refuses different bytes changed $when the yes", async ({ tool, when }) => {
  const file = join(workspace, path);
  writeFileSync(file, "start\n");
  const other = "workspace/output/other.txt";
  const args = tool === "fs.write" ? { path, content: "out" } : tool === "fs.edit" ? { path, find: "start", replace: "out" }
    : patch("*** Add File: " + other + "\n+new\n*** Update File: " + path + "\n@@\n-start\n+out");
  const unread = await agentCall({ workspace, tool, args });
  expect(unread.asked).toEqual([]);
  expect(unread.content).toContain("requires reading");
  expect(request()).toBeUndefined();
  const call = await agentCall({ workspace, tool, args, readFirst: path, answerWith: async approvalId => {
    if (when === "before") writeFileSync(file, "changed");
    const result = decideApprovalForIntent({ workspace, approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "Reviewed",
      userId: STARTED_IT.userId, username: STARTED_IT.userId, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
    expect(result.approval.status).toBe("QUORUM_MET");
    if (when === "after") writeFileSync(file, "changed");
  } });
  expect(call.asked).toEqual([tool]);
  expect(listApprovalRequests({ workspace })).toHaveLength(1);
  expect(call.content).toContain("The file changed. Ask again.");
  expect(request()).toMatchObject({ status: "CONSUMED", files: [
    ...(tool === "apply_patch" ? [{ op: "create", path: other, beforeSha256: null }] : []),
    { op: "change", path, beforeSha256: sha256Hex("start\n") }
  ] });
  expect(readFileSync(file, "utf8")).toBe("changed");
  expect(existsSync(join(workspace, other))).toBe(false);
});
