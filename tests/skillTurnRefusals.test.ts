import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { admitLoadedSkill, applySkillToolRestriction, prepareSkillTurn, workspaceSkillRoots, type PreparedSkillTurn } from "../src/skills/skillTurn.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * P6.2 / HP-19 / HP-29: the refusals on the way into a `/name` turn. Skill discovery that cannot be completed stops the
 * turn with the reason (never a partial catalog), and a skill whose arguments cannot be read is named with the reason.
 */
const asRoot = process.getuid?.() === 0;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) { chmodSync(directory, 0o700); rmSync(directory, { recursive: true, force: true }); }
});
function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-turn-")));
  directories.push(root);
  return root;
}
function trusted(): string {
  const root = folder();
  mkdirSync(join(root, ".amc"), { recursive: true });
  trustFolderForTest(root);
  return root;
}
function skill(root: string, name: string, body: string): void {
  mkdirSync(join(root, ".amc", "skills", name), { recursive: true });
  writeFileSync(join(root, ".amc", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} does a thing\n---\n${body}\n`);
}

describe("workspaceSkillRoots refuses an incomplete discovery", () => {
  it("refuses a home anchor that cannot be resolved, and the turn names why", () => {
    const root = folder();
    writeFileSync(join(root, "file"), "");
    const home = join(root, "file", "amc-home");
    expect(() => workspaceSkillRoots(root, home, { ignoreFolderTrust: true }))
      .toThrow("Skill root discovery is incomplete: a selected workspace or home anchor could not be resolved.");
    expect(prepareSkillTurn({ workspace: root, prompt: "/x", amcHome: home }))
      .toEqual({ ok: false, reason: "Skill root discovery is incomplete: a selected workspace or home anchor could not be resolved." });
  });

  it.skipIf(asRoot)("refuses when a repository boundary cannot be examined", () => {
    const root = folder();
    const locked = join(root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    directories.unshift(locked);
    expect(() => workspaceSkillRoots(locked, undefined, { ignoreFolderTrust: true }))
      .toThrow("Skill root discovery is incomplete: a repository boundary could not be examined.");
  });

  it("refuses past 64 ancestor folders instead of searching on", () => {
    const deep = join(folder(), ...Array.from({ length: 70 }, () => "d"));
    mkdirSync(deep, { recursive: true });
    expect(() => workspaceSkillRoots(deep, undefined, { ignoreFolderTrust: true }))
      .toThrow("Skill root discovery is incomplete: the 64-directory ancestor traversal limit was reached.");
  });
});

describe("prepareSkillTurn in a trusted folder", () => {
  it("reports an incomplete discovery for an unknown name rather than saying it does not exist", () => {
    const root = trusted();
    writeFileSync(join(root, ".amc", "skills"), "not a folder");
    const turn = prepareSkillTurn({ workspace: root, prompt: "/deploy now" });
    expect(turn.ok).toBe(false);
    expect(turn.ok ? "" : turn.reason).toBe(`skill discovery is incomplete: root is not a directory (${join(root, ".amc", "skills")})`);
  });

  it("names the skill and the reason when its arguments cannot be read", () => {
    const root = trusted();
    skill(root, "deploy", "Deploy to $1");
    const words = Array.from({ length: 33 }, (_, index) => `w${index}`).join(" ");
    expect(prepareSkillTurn({ workspace: root, prompt: `/deploy ${words}` }))
      .toEqual({ ok: false, reason: "skill \"deploy\": more than 32 positional skill arguments" });
  });

  it("lists what the workspace has for an unknown name", () => {
    const root = trusted();
    skill(root, "deploy", "Deploy");
    expect(prepareSkillTurn({ workspace: root, prompt: "/lnit" })).toEqual({
      ok: false, unknown: { name: "lnit", known: ["deploy", "init", "review", "security-review", "simplify"] },
      reason: "no skill named \"lnit\"; this workspace has: deploy, init, review, security-review, simplify"
    });
  });
});

describe("applySkillToolRestriction", () => {
  const turn: PreparedSkillTurn = { ok: true, prompt: "p", contextPlugins: [], disallowedTools: ["bash"], loaded: { name: "deploy" } as never };
  const registry = (restrict: () => unknown) => ({ defines: () => true, restrict });

  it("turns a refused restriction into a refusal string, never a throw", () => {
    expect(applySkillToolRestriction(registry(() => { throw new Error("frozen registry"); }), turn, "a"))
      .toBe("skill \"deploy\": its disallowed-tools could not be applied (frozen registry)");
    expect(applySkillToolRestriction(registry(() => { throw "no"; }), turn, "a"))
      .toBe("skill \"deploy\": its disallowed-tools could not be applied (restriction refused)");
  });
});

describe("admitLoadedSkill", () => {
  it("checks nothing for a turn without a loaded skill or a session", () => {
    expect(admitLoadedSkill("/nowhere", "s1", { ok: true, prompt: "p", contextPlugins: [], disallowedTools: [] })).toBeUndefined();
    expect(admitLoadedSkill("/nowhere", undefined, { ok: true, prompt: "p", contextPlugins: [], disallowedTools: [], loaded: { name: "x" } as never })).toBeUndefined();
  });

  it("admits a loaded skill when the resumed session cannot be read (no baseline to differ from)", () => {
    const root = trusted();
    skill(root, "deploy", "Deploy");
    const turn = prepareSkillTurn({ workspace: root, prompt: "/deploy" });
    expect(turn.ok).toBe(true);
    mkdirSync(join(root, ".amc", "session-store.json"));
    expect(admitLoadedSkill(root, "sess-unreadable", turn)).toBeUndefined();
  });
});
