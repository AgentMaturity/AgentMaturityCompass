import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildHarnessRecord, diffHarnessRecords, harnessDigest, harnessRecordSchema, workspaceHarnessDigest,
  type RunHarness, type WorkspaceHarness } from "../src/harness/harnessRecord.js";

const h = (c: string): string => c.repeat(64);
const workspace = (): WorkspaceHarness => ({
  amcVersion: "1.2.0",
  folderTrust: { trusted: true, reason: "consented" },
  instructionFiles: [{ path: "docs/AGENTS.md", sha256: h("1"), imports: [] }, { path: "AGENTS.md", sha256: h("2"), imports: [{ path: "rules.md", sha256: h("3") }] }],
  hooks: { active: true, status: "trusted", trustMark: h("4") },
  skills: [{ name: "zeta", tier: "reviewed", scope: "amc", sha256: h("5"), treeSha256: h("6") }, { name: "Alpha", tier: "unreviewed", scope: "claude-home", sha256: h("7"), treeSha256: null }],
  toolsConfig: { sha256: h("8"), signed: true },
  actionPolicy: h("9"), approvalPolicy: h("a"), budgets: null,
  compiledPolicy: { policyDigest: `sha256:${h("b")}`, planDigest: h("c") },
  managedFloor: { state: "none", policyId: null, rulesSha256: null },
  mcpServers: [{ scope: "user", id: "web", sha256: h("d") }, { scope: "project", id: "db", sha256: h("e") }],
  subagents: h("f"), agentResources: h("0"), sandbox: "confined"
});
const run = (): RunHarness => ({ model: { providerId: "stub", model: "amc-stub-1" }, fallbackRoutes: [], providerParams: h("1"),
  loopSettings: h("2"), systemPrompt: h("3"), offeredTools: h("4"), composition: h("5") });
const record = (w: Partial<WorkspaceHarness> = {}, r: Partial<RunHarness> | null = {}) =>
  buildHarnessRecord({ agentId: "default", workspace: { ...workspace(), ...w }, run: r === null ? null : { ...run(), ...r } });

/** One different value for every component. */
const WORKSPACE_CHANGES: { [K in keyof WorkspaceHarness]: WorkspaceHarness[K] } = {
  amcVersion: "1.2.1", folderTrust: { trusted: false, reason: "not-trusted" },
  instructionFiles: [{ path: "AGENTS.md", sha256: h("9"), imports: [] }],
  hooks: { active: true, status: "trusted", trustMark: h("e") },
  skills: [{ name: "zeta", tier: "unreviewed", scope: "amc", sha256: h("5"), treeSha256: h("6") }],
  toolsConfig: { sha256: h("8"), signed: false }, actionPolicy: h("1"), approvalPolicy: null, budgets: h("2"),
  compiledPolicy: null, managedFloor: { state: "active", policyId: "org", rulesSha256: h("3") },
  mcpServers: [], subagents: h("4"), agentResources: h("5"), sandbox: "refused"
};
const RUN_CHANGES: { [K in keyof RunHarness]: RunHarness[K] } = {
  model: { providerId: "stub", model: "other" }, fallbackRoutes: [{ providerId: "b", model: "m" }], providerParams: h("9"),
  loopSettings: null, systemPrompt: h("a"), offeredTools: null, composition: h("b")
};

describe("harness record (HP-35)", () => {
  it("is a strict versioned schema with canonical bytes: key order and list order do not change the digest", () => {
    const a = record();
    const shuffled = buildHarnessRecord({ agentId: "default", run: run(), workspace: Object.fromEntries(Object.entries({ ...workspace(),
      skills: [...(workspace().skills as unknown[])].reverse(), mcpServers: [...(workspace().mcpServers as unknown[])].reverse(),
      instructionFiles: [...(workspace().instructionFiles as unknown[])].reverse() }).reverse()) as WorkspaceHarness });
    expect(harnessDigest(shuffled)).toBe(harnessDigest(a));
    expect(harnessDigest(a)).toMatch(/^[0-9a-f]{64}$/);
    // Sorted by code unit, never by locale: "Alpha" before "zeta" and "AGENTS.md" before "docs/".
    expect((a.workspace.skills as { name: string }[]).map(skill => skill.name)).toEqual(["Alpha", "zeta"]);
    expect((a.workspace.instructionFiles as { path: string }[]).map(file => file.path)).toEqual(["AGENTS.md", "docs/AGENTS.md"]);
    expect(harnessRecordSchema.safeParse({ ...a, extra: 1 }).success).toBe(false);
    expect(harnessRecordSchema.safeParse({ ...a, workspace: { ...a.workspace, hooks: { active: true, status: "trusted", trustMark: "not-hex" } } }).success).toBe(false);
    expect(harnessRecordSchema.safeParse({ ...a, schema: "amc.harness-record/v2" }).success).toBe(false);
  });

  it("gives the same digest in a fresh process (no time, host or random value in the bytes)", () => {
    const script = `import("./src/harness/harnessRecord.ts").then(m => console.log(m.harnessDigest(m.buildHarnessRecord(${JSON.stringify({ agentId: "default", workspace: workspace(), run: run() })}))))`;
    const out = spawnSync(process.execPath, ["--import", "tsx", "-e", script], { encoding: "utf8", cwd: process.cwd(), env: { ...process.env, TZ: "Pacific/Kiritimati", LANG: "tr_TR.UTF-8" } });
    expect(out.stderr).toBe("");
    expect(out.stdout.trim()).toBe(harnessDigest(record()));
  });

  it.each(Object.keys(WORKSPACE_CHANGES) as (keyof WorkspaceHarness)[])("a change to %s changes the digest and diff names exactly it", name => {
    const changed = record({ [name]: WORKSPACE_CHANGES[name] });
    expect(harnessDigest(changed)).not.toBe(harnessDigest(record()));
    expect(workspaceHarnessDigest(changed)).not.toBe(workspaceHarnessDigest(record()));
    expect(diffHarnessRecords(record(), changed).changed).toEqual([name]);
  });

  it.each(Object.keys(RUN_CHANGES) as (keyof RunHarness)[])("a change to the run's %s changes the digest and diff names exactly it", name => {
    const changed = record({}, { [name]: RUN_CHANGES[name] });
    expect(harnessDigest(changed)).not.toBe(harnessDigest(record()));
    expect(workspaceHarnessDigest(changed)).toBe(workspaceHarnessDigest(record()));
    expect(diffHarnessRecords(record(), changed)).toMatchObject({ same: false, changed: [name], movedWith: [] });
  });

  it("names an aggregate only when nothing that feeds it moved, and lists it as moved with its cause otherwise", () => {
    const both = record({ skills: [] }, { offeredTools: h("9") });
    expect(diffHarnessRecords(record(), both)).toMatchObject({ changed: ["skills"], movedWith: ["offeredTools"] });
    expect(diffHarnessRecords(record(), record({}, { offeredTools: h("9") })).changed).toEqual(["offeredTools"]);
    expect(diffHarnessRecords(record(), record()).same).toBe(true);
    expect(diffHarnessRecords(record(), { ...record(), agentId: "other" }).changed).toEqual(["agentId"]);
  });

  it("compares a show record (no run part) with a session record on the workspace part only", () => {
    const shown = record({}, null);
    const diff = diffHarnessRecords(shown, record());
    expect(diff).toMatchObject({ same: false, changed: [], movedWith: [] });
    expect(diff.notCompared).toEqual(Object.keys(RUN_CHANGES));
    expect(workspaceHarnessDigest(shown)).toBe(workspaceHarnessDigest(record()));
    expect(diffHarnessRecords(shown, record({}, null)).same).toBe(true);
  });

  it("records a component that could not be read by a fixed code, which counts as a change", () => {
    const failed = record({ hooks: { unreadable: "eacces" } });
    expect(diffHarnessRecords(record(), failed).changed).toEqual(["hooks"]);
    expect(harnessRecordSchema.safeParse({ ...failed, workspace: { ...failed.workspace, hooks: { unreadable: "/Users/x/secret path" } } }).success).toBe(false);
  });
});
