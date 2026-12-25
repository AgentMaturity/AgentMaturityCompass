import { existsSync, appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest } from "../src/harness/harnessRecord.js";
import { floorComponent, readWorkspaceHarness } from "../src/harness/harnessWorkspace.js";
import type { ManagedState } from "../src/managed/managedPolicy.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const SECRET = "sk-planted-harness-secret-0042";
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function folder(trust = true): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-ws-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CLAUDE_HOME", join(home, "claude"));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  if (trust) trustFolderForTest(dir);
  return dir;
}
const recordOf = (dir: string) => buildHarnessRecord({ agentId: "default", workspace: readWorkspaceHarness(dir, "default").workspace, run: null });
const changedBetween = (dir: string, change: () => void): string[] => {
  const before = recordOf(dir);
  change();
  return diffHarnessRecords(before, recordOf(dir)).changed as string[];
};
function skill(dir: string, name: string, body: string): void {
  mkdirSync(join(dir, ".amc", "skills", name), { recursive: true });
  writeFileSync(join(dir, ".amc", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: demo skill\n---\n${body}\n`);
}
/** A hook running a bound script under .amc/hooks/ (the form hooks.json accepts); the script's text is the planted secret. */
function writeHooks(dir: string, script: string): void {
  mkdirSync(join(dir, ".amc", "hooks"), { recursive: true });
  writeFileSync(join(dir, ".amc", "hooks", "check.js"), script);
  writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: `${process.execPath} .amc/hooks/check.js` }] }] } }));
}
function trustHooks(dir: string): void {
  const load = loadNativeCommandHooks(dir);
  if (load.status !== "untrusted") throw new Error(`fixture hooks are ${load.status}`);
  trustNativeCommandHooks(dir, load.mark);
}

describe("the workspace half of the harness record (HP-35)", () => {
  it("is the same on every read and holds no absolute path, time or host name", () => {
    const dir = folder();
    const a = readWorkspaceHarness(dir, "default");
    const b = readWorkspaceHarness(dir, "default");
    expect(harnessDigest(buildHarnessRecord({ agentId: "default", workspace: a.workspace, run: null })))
      .toBe(harnessDigest(buildHarnessRecord({ agentId: "default", workspace: b.workspace, run: null })));
    const text = JSON.stringify(a.workspace);
    expect(text).not.toContain(dir);
    expect(text).not.toContain(tmpdir());
    expect(a.workspace).toMatchObject({ folderTrust: { trusted: true }, hooks: { active: false, status: "absent", trustMark: null }, instructionFiles: [], skills: ["init", "review", "security-review", "simplify"].map(name => ({ name, tier: "builtin", scope: "amc" })) });
    expect(a.context.unreadable).toEqual([]);
  });

  it("names a changed instruction file, and keeps only its relative path and digest", () => {
    const dir = folder();
    expect(changedBetween(dir, () => writeFileSync(join(dir, "AGENTS.md"), `Use the token ${SECRET}.\n`))).toEqual(["instructionFiles"]);
    expect(recordOf(dir).workspace.instructionFiles).toEqual([{ path: "AGENTS.md", sha256: expect.stringMatching(/^[0-9a-f]{64}$/), imports: [] }]);
    expect(changedBetween(dir, () => appendFileSync(join(dir, "AGENTS.md"), "More.\n"))).toEqual(["instructionFiles"]);
    expect(JSON.stringify(recordOf(dir))).not.toContain(SECRET);
  });

  it("names hooks: active only once trusted, and a changed hooks file is no longer the active one", () => {
    const dir = folder();
    expect(changedBetween(dir, () => writeHooks(dir, `// ${SECRET}\n`))).toEqual(["hooks"]);
    expect(recordOf(dir).workspace.hooks).toEqual({ active: false, status: "untrusted", trustMark: null });
    expect(changedBetween(dir, () => trustHooks(dir))).toEqual(["hooks"]);
    expect(recordOf(dir).workspace.hooks).toMatchObject({ active: true, status: "trusted", trustMark: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(changedBetween(dir, () => writeHooks(dir, "// other\n"))).toEqual(["hooks"]);
    expect(JSON.stringify(readWorkspaceHarness(dir, "default"))).not.toContain(SECRET);
  });

  it("names skills: each offered skill with tier, scope and digests, never its text", () => {
    const dir = folder();
    expect(changedBetween(dir, () => skill(dir, "deploy", `Deploy with ${SECRET}.`))).toEqual(["skills"]);
    const [offered] = recordOf(dir).workspace.skills as { name: string; tier: string; scope: string; sha256: string }[];
    expect(offered).toMatchObject({ name: "deploy", tier: "unreviewed", scope: "amc", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(changedBetween(dir, () => skill(dir, "deploy", "Deploy carefully."))).toEqual(["skills"]);
    const read = readWorkspaceHarness(dir, "default");
    expect(JSON.stringify(read)).not.toContain(SECRET);
    expect(read.context.skillPaths[0]?.sourcePath).toContain(join(".amc", "skills", "deploy"));
  });

  it("names MCP servers by scope, id and file digest; the server's environment never appears", () => {
    const dir = folder();
    const server = { schemaVersion: 1, server: { id: "web", command: process.execPath, args: ["-e", `/* ${SECRET} */ 0`] } };
    expect(changedBetween(dir, () => { mkdirSync(join(dir, ".amc", "mcp"), { recursive: true }); writeFileSync(join(dir, ".amc", "mcp", "web.json"), JSON.stringify(server)); }))
      .toEqual(["mcpServers"]);
    expect(recordOf(dir).workspace.mcpServers).toEqual([{ scope: "project", id: "web", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(JSON.stringify(readWorkspaceHarness(dir, "default"))).not.toContain(SECRET);
  });

  it.each([["budgets", ".amc/budgets.yaml"], ["actionPolicy", ".amc/action-policy.yaml"], ["approvalPolicy", ".amc/approval-policy.yaml"]])(
    "names the %s file when its bytes change", (component, rel) => {
      const dir = folder();
      if (!existsSync(join(dir, rel))) initApprovalPolicy(dir); // absent reads as the default policy, which this writes
      expect(changedBetween(dir, () => appendFileSync(join(dir, rel), "\n# a comment alone changes nothing\n"))).toEqual([]);
      expect(changedBetween(dir, () => appendFileSync(join(dir, rel), "\nzz_harness_test: 1\n"))).toEqual([component]);
    });

  it("names the agent's files (the Enforce resource manifest) and the sub-agent definitions", () => {
    const dir = folder();
    expect(changedBetween(dir, () => appendFileSync(getAgentPaths(dir, "default").promptAddendum, "\nBe brief.\n"))).toEqual(["agentResources"]);
    expect(changedBetween(dir, () => {
      mkdirSync(join(dir, ".amc", "agents"), { recursive: true });
      writeFileSync(join(dir, ".amc", "agents", "reviewer.md"), "---\nname: reviewer\ndescription: reviews\n---\nReview.\n");
    })).toEqual(["subagents"]);
  });

  it("reads an untrusted folder as no instruction files, no folder skills and hooks not active", () => {
    const dir = folder(false);
    writeFileSync(join(dir, "AGENTS.md"), "rules\n");
    writeHooks(dir, "// x\n");
    skill(dir, "deploy", "body");
    expect(readWorkspaceHarness(dir, "default").workspace).toMatchObject({ folderTrust: { trusted: false }, instructionFiles: [], skills: ["init", "review", "security-review", "simplify"].map(name => ({ name, tier: "builtin", scope: "amc" })),
      hooks: { active: false, status: "folder-not-trusted", trustMark: null } });
  });

  it("records a component that cannot be read by its error code instead of failing", () => {
    const dir = folder();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-outside-")));
    dirs.push(outside);
    const memory = join(getAgentPaths(dir, "default").rootDir, "memory");
    rmSync(memory, { recursive: true, force: true });
    mkdirSync(getAgentPaths(dir, "default").rootDir, { recursive: true });
    symlinkSync(outside, memory);
    const read = readWorkspaceHarness(dir, "default");
    expect(read.workspace.agentResources).toEqual({ unreadable: expect.stringMatching(/^[a-z0-9-]+$/) });
    expect(read.context.unreadable).toEqual([{ component: "agentResources", code: (read.workspace.agentResources as { unreadable: string }).unreadable }]);
    expect(JSON.stringify(read.workspace)).not.toContain(outside);
  });

  it("keeps the floor's rules as identity and its sequence and dates as context, so a re-signed copy is the same harness", () => {
    const policy = { policyId: "org", sequence: 1, issuedAt: "2026-11-01T00:00:00Z", floor: { tools: { deny: ["bash"] } } };
    const state = (p: object): ManagedState => ({ state: "active", policy: p, envelopeSha256: "e".repeat(64), signerKeyIds: ["k1"], path: "/x" } as unknown as ManagedState);
    const first = floorComponent(state(policy));
    expect(floorComponent(state({ ...policy, sequence: 2, issuedAt: "2026-11-20T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z" }))).toEqual(first);
    expect(floorComponent(state({ ...policy, floor: { tools: { deny: ["bash", "fs.write"] } } }))).not.toEqual(first);
    expect(first).toMatchObject({ state: "active", policyId: "org", rulesSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(floorComponent({ state: "none" })).toEqual({ state: "none", policyId: null, rulesSha256: null });
    expect(floorComponent({ state: "refused", reason: "bad" })).toEqual({ state: "refused", policyId: null, rulesSha256: null });
  });
});
