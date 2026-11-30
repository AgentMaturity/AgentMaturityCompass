import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * P6.2: failures prepareSkillTurn does not expect. A thrown value that is not an Error still stops the turn with a
 * plain reason, and an error that is not a skill-argument error propagates instead of being reported as one.
 */
const fail = vi.hoisted(() => ({ trust: undefined as unknown, render: undefined as unknown }));
vi.mock("../src/security/workspaceTrust.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/security/workspaceTrust.js")>();
  return { ...actual, admitFolderContent: (...args: Parameters<typeof actual.admitFolderContent>) => {
    if (fail.trust !== undefined) throw fail.trust;
    return { ...actual.admitFolderContent(...args), loaded: true };
  } };
});
vi.mock("../src/skills/skillArguments.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/skills/skillArguments.js")>();
  return { ...actual, renderSkillBody: (...args: Parameters<typeof actual.renderSkillBody>) => {
    if (fail.render !== undefined) throw fail.render;
    return actual.renderSkillBody(...args);
  } };
});
const { prepareSkillTurn } = await import("../src/skills/skillTurn.js");

const directories: string[] = [];
afterEach(() => {
  fail.trust = undefined; fail.render = undefined;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("prepareSkillTurn on unexpected failures", () => {
  it("stops the turn with a plain reason when discovery throws something that is not an Error", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-turn-x-")));
    directories.push(root);
    fail.trust = "not an error";
    expect(prepareSkillTurn({ workspace: root, prompt: "/deploy" })).toEqual({ ok: false, reason: "Skill root discovery is incomplete." });
  });

  it("propagates a render failure that is not about the skill's arguments", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-turn-x-")));
    directories.push(root);
    mkdirSync(join(root, ".amc", "skills", "deploy"), { recursive: true });
    writeFileSync(join(root, ".amc", "skills", "deploy", "SKILL.md"), "---\nname: deploy\ndescription: ship it\n---\nDeploy\n");
    fail.render = new TypeError("renderer broke");
    expect(() => prepareSkillTurn({ workspace: root, prompt: "/deploy" })).toThrow("renderer broke");
  });
});
