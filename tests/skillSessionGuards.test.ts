/**
 * HP-29 review fixes and `paths`: write marks decided on real paths (case and symbolic-link parents), the session
 * baseline compared after every step and at close whatever wrote the skill, the tier bound to the bytes that load,
 * and `paths` activation.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { markSkillWrites, skillOfWrite, describeSkillRows, skillDiscoveryRow } from "../src/skills/skillEvidence.js";
import { skillLoadTool } from "../src/skills/skillLoadTool.js";
import { governedSkillCatalog, skillMarkRoots, stillAsDecided } from "../src/skills/skillTiers.js";
import { skillTreeDigest, TREE_CHANGED } from "../src/skills/skillTree.js";
import { readSkillTrust } from "../src/skills/skillTrustStore.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { initWorkspace } from "../src/workspace.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let base: string, workspace: string, amcHome: string;
const skill = (root: string, name: string, front: string, body: string): string => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\n${front}---\n${body}\n`);
  return join(root, name);
};
const exec = (name: string): ToolExecution => ({ name: "skill.load", arguments: { name }, effectiveMode: "EXECUTE", agentId: "default",
  callId: "c1", workspace, sessionId: "s1" } as unknown as ToolExecution);
const marks = (): string[] => { const store = readSkillTrust(); return store === "corrupt" ? ["corrupt"] : Object.keys(store.marks); };

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-guards-")));
  workspace = join(base, "ws"); amcHome = join(base, "amc-home");
  mkdirSync(join(workspace, ".git"), { recursive: true });
  vi.stubEnv("AMC_CLAUDE_HOME", join(base, "claude"));
  vi.stubEnv("AMC_HOME", amcHome);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

describe("write marks on real paths", () => {
  it("marks a write whose path differs only in case on a case-insensitive disk, and through a symbolic-link parent", () => {
    mkdirSync(join(workspace, ".claude", "skills"), { recursive: true });
    mkdirSync(join(workspace, ".amc", "skills"), { recursive: true });
    const roots = skillMarkRoots([join(workspace, ".amc", "skills")]);
    // Whether or not this disk ignores case, the case variant is treated as the root (marking more is safe).
    expect(skillOfWrite(join(workspace, ".Claude", "Skills", "x", "SKILL.md"), roots)?.toLowerCase()).toBe(join(workspace, ".claude", "skills", "x").toLowerCase());
    symlinkSync(join(workspace, ".amc"), join(base, "alias"));
    expect(skillOfWrite(join(base, "alias", "skills", "y", "SKILL.md"), roots)).toBe(join(workspace, ".amc", "skills", "y"));
    expect(skillOfWrite(join(workspace, "src", "skills", "z.md"), roots)).toBeNull();
    expect(skillOfWrite(join(workspace, ".amc", "commands", "c.md"), roots)).toBe(join(workspace, ".amc", "commands", "c.md"));
  });

  it("marks before the file tool writes, and never in SIMULATE", () => {
    mkdirSync(join(workspace, ".amc", "skills"), { recursive: true });
    const inner = vi.fn();
    const checkpoint = markSkillWrites(inner, () => skillMarkRoots([join(workspace, ".amc", "skills")]));
    const execution = { name: "fs.write", callId: "c9", workspace, effectiveMode: "SIMULATE" } as unknown as ToolExecution;
    checkpoint(execution, ".amc/skills/new/SKILL.md", null, Buffer.from("x"));
    expect(marks()).toEqual([]);
    checkpoint({ ...execution, effectiveMode: "EXECUTE" }, ".amc/skills/new/SKILL.md", null, Buffer.from("x"));
    expect(marks()).toEqual([join(workspace, ".amc", "skills", "new")]);
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

describe("tier bound to the bytes that load", () => {
  it("returns TREE_CHANGED when SKILL.md no longer hashes to the parsed digest, and the loaders refuse it", async () => {
    trustFolderForTest(workspace);
    const dir = skill(join(workspace, ".amc", "skills"), "notes", "description: Notes\n", "First.");
    const catalog = governedSkillCatalog(workspaceSkillRoots(workspace));
    const notes = catalog.skills.find(one => one.name === "notes")!;
    expect(stillAsDecided(notes)).toBe(true);
    writeFileSync(join(dir, "SKILL.md"), "---\nname: notes\ndescription: Notes\n---\nSwapped.\n");
    expect(skillTreeDigest(notes)).toBe(TREE_CHANGED);
    expect(stillAsDecided(notes)).toBe(false);
    // A sibling changed after the decision also fails the load-time check.
    writeFileSync(join(dir, "SKILL.md"), "---\nname: notes\ndescription: Notes\n---\nFirst.\n");
    writeFileSync(join(dir, "extra.sh"), "echo hi\n");
    expect(stillAsDecided(notes)).toBe(false);
  });
});

describe("session baseline on every step and at close", () => {
  function initialised(): void {
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    const ledger = openLedger(workspace);
    ledger.startSession({ sessionId: "skill-guard-session", runtime: "amc", binaryPath: "test", binarySha256: "test" });
    ledger.close();
    initBudgets(workspace, "default");
    writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
    trustFolderForTest(workspace);
  }

  it("marks a skill changed by any writer (here: not a file tool) at the next step, and again at close", async () => {
    initialised();
    const dir = skill(join(workspace, ".amc", "skills"), "notes", "description: Notes\n", "First.");
    const tools = agentToolset({ workspace, agentId: "default", sessionId: "skill-guard-session" });
    try {
      writeFileSync(join(dir, "SKILL.md"), "---\nname: notes\ndescription: Notes\n---\nChanged by a shell.\n");
      expect(marks()).toEqual([]);
      tools.seam.schemas();
      expect(marks()).toEqual([realpathSync(dir)]);
      const added = skill(join(workspace, ".amc", "skills"), "added", "description: Added\n", "New.");
      await tools.shutdown();
      expect(marks().sort()).toEqual([realpathSync(added), realpathSync(dir)].sort());
    } finally { await tools.close(); }
    // In the next session both come back unreviewed.
    expect(governedSkillCatalog(workspaceSkillRoots(workspace)).held.map(one => [one.name, one.state])).toEqual([["added", "unreviewed"], ["notes", "unreviewed"]]);
  });
});

describe("paths activation", () => {
  it("offers a paths skill to the model only after a matching file was read", async () => {
    trustFolderForTest(workspace);
    skill(join(workspace, ".amc", "skills"), "tsrules", "description: TypeScript rules\npaths:\n  - src/**/*.ts\n", "Use strict types.");
    mkdirSync(join(workspace, "src", "a"), { recursive: true });
    const touched: string[] = [];
    const tool = skillLoadTool({ roots: workspaceSkillRoots(workspace), record: () => undefined, touched: { workspace, paths: () => touched } });
    expect(tool.description).not.toContain("tsrules");
    await expect(tool.body(exec("tsrules"))).rejects.toThrow(/no loadable skill named "tsrules"/);
    touched.push(join(workspace, "README.md"));
    expect(tool.description).not.toContain("tsrules");
    touched.push(join(workspace, "src", "a", "b.ts"));
    expect(tool.description).toContain("- tsrules: TypeScript rules");
    expect((await tool.body(exec("tsrules"))).ok).toBe(true);
  });

  it("refuses a paths glob that is absolute or climbs out, and leaves a person's /name alone", () => {
    trustFolderForTest(workspace);
    skill(join(workspace, ".amc", "skills"), "bad", "description: Bad\npaths: ../outside/**\n", "Body.");
    skill(join(workspace, ".amc", "skills"), "ok", "description: Fine\npaths: docs/*.md\n", "Body.");
    const catalog = governedSkillCatalog(workspaceSkillRoots(workspace));
    expect(catalog.problems.map(one => one.name)).toContain("bad");
    expect(prepareSkillTurn({ workspace, prompt: "/ok go", acceptedBy: "cli" })).toMatchObject({ ok: true });
  });
});

describe("session show", () => {
  it("lists what discovery offered and held, and each model load with its tier", () => {
    trustFolderForTest(workspace);
    skill(join(workspace, ".amc", "skills"), "notes", "description: Notes\n", "Body.");
    skill(join(base, "claude", "skills"), "deploy", "description: Deploy\n", "Body.");
    const row = skillDiscoveryRow(governedSkillCatalog(workspaceSkillRoots(workspace)), "s1");
    const load = { auditType: "NATIVE_SKILL_LOAD", decision: "allow", skill: "notes", skillDigest: "a".repeat(64), tier: "unreviewed", scope: "amc" };
    const old = { auditType: "NATIVE_SKILL_LOAD", decision: "allow", skill: "old", skillDigest: "b".repeat(64) };
    const lines = describeSkillRows([row, load, old].map(meta => ({ event_type: "audit", meta_json: JSON.stringify(meta) })));
    expect(lines).toEqual([
      "Skills offered: notes (unreviewed, amc).",
      "Skills not loaded: deploy (unreviewed).",
      `Skill loaded by the model: notes (unreviewed, amc; sha256 ${"a".repeat(16)}).`,
      `Skill loaded by the model: old (tier not recorded (session from before HP-29); sha256 ${"b".repeat(16)}).`
    ]);
    expect(JSON.stringify(row)).not.toContain("Body.");
  });
});
