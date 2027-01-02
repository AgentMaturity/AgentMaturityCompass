/** "Only when I ask" (src/skills/skillSwitches.ts): what an AI may start by itself, and what stays with the person. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listSkills, showSkill } from "../src/skills/skillDesk.js";
import { skillLoadTool } from "../src/skills/skillLoadTool.js";
import { SKILL_SWITCHES_REL, switchSkills } from "../src/skills/skillSwitches.js";
import { governedSkillCatalog } from "../src/skills/skillTiers.js";
import { readSkillTrust, recordSkillReview, SKILL_TRUST_REL } from "../src/skills/skillTrustStore.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

let base: string, workspace: string, amcHome: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-switch-")));
  workspace = join(base, "ws"); amcHome = join(base, "amc-home");
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: amcHome, AMC_CLAUDE_HOME: join(base, "claude") })) vi.stubEnv(name, value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

/** A skill in AMC's own folder that a person accepted. Returns its folder. */
function accepted(name: string, body = "Say it in two sentences.", top = ""): string {
  const folder = join(amcHome, "skills", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}.\n${top}---\n${body}\n`);
  const found = [...catalog().held, ...catalog().skills].find(one => one.name === name)!;
  recordSkillReview({ name, sourcePath: folder, treeSha256: found.governance.treeSha256!, decision: "accepted" }, workspace);
  return folder;
}
const catalog = () => governedSkillCatalog(workspaceSkillRoots(workspace));
/** What the AI reads about the skills at the start of a chat. */
const told = () => skillLoadTool({ roots: workspaceSkillRoots(workspace), record: () => undefined }).description;
const typed = (name: string) => prepareSkillTurn({ workspace, prompt: `/${name}`, acceptedBy: "cli" }).ok;
const card = (name: string) => listSkills(workspace).skills.find(one => one.name === name)!;

it("one skill waits for the person, also in its next version, and the others do not", () => {
  const letters = accepted("letters");
  accepted("plans");
  expect(told()).toContain("- letters:");
  switchSkills([letters], true, "asha");
  expect(told()).not.toContain("- letters:");
  expect(told()).toContain("- plans:");
  expect([typed("letters"), card("letters").onlyWhenAsked, card("plans").onlyWhenAsked]).toEqual([true, "skill", null]);
  expect(showSkill(workspace, "letters")!.limits.onlyWhenYouAsk).toBe(true);
  accepted("letters", "Say it in three sentences.");
  expect(told()).not.toContain("- letters:");
  switchSkills([letters], false, "asha");
  expect(told()).toContain("- letters:");
});

it("closing counts in a chat that is open: the AI cannot start the skill any more, the person can", async () => {
  const letters = accepted("letters"), tool = skillLoadTool({ roots: workspaceSkillRoots(workspace), record: () => undefined });
  const start = () => tool.body({ arguments: { name: "letters" }, effectiveMode: "EXECUTE" } as unknown as Parameters<typeof tool.body>[0]);
  expect((await start()).ok).toBe(true);
  switchSkills([letters], true, "asha");
  await expect(start()).rejects.toThrow('no loadable skill named "letters"');
  expect(typed("letters")).toBe(true);
});

it("the switch for all closes every skill and leaves the single ones as they were", () => {
  const letters = accepted("letters");
  accepted("plans");
  switchSkills([letters], true, "asha");
  switchSkills("all", true, "asha");
  expect(told()).toContain("No skills are installed");
  expect([typed("plans"), card("plans").onlyWhenAsked, listSkills(workspace).byItself.onlyWhenAsked]).toEqual([true, "all", true]);
  switchSkills("all", false, "asha");
  expect(told()).toContain("- plans:");
  expect(card("letters").onlyWhenAsked).toBe("skill");
});

it("a skill whose own file closes it says so", () => {
  accepted("quiet", "Say it.", "disable-model-invocation: true\n");
  expect(card("quiet").onlyWhenAsked).toBe("file");
});

it("while the file of the switches cannot be read, no AI starts a skill, and the page says why", () => {
  const folder = accepted("letters");
  switchSkills([folder], false, "asha");
  writeFileSync(join(amcHome, SKILL_SWITCHES_REL), "{ not a list");
  expect(told()).not.toContain("- letters:");
  expect(typed("letters")).toBe(true);
  expect(listSkills(workspace).notes.join(" ")).toContain("so no AI starts a skill by itself. Move that file aside");
  expect(() => { switchSkills("all", false, "asha"); }).toThrow("cannot be read");
});

it("the decisions about skills stay in a form that an older AMC reads", () => {
  const folder = accepted("letters"), before = readFileSync(join(amcHome, SKILL_TRUST_REL), "utf8");
  switchSkills([folder], true, "asha");
  expect(readFileSync(join(amcHome, SKILL_TRUST_REL), "utf8")).toBe(before);
  expect(readSkillTrust()).not.toBe("corrupt");
});

it("says which skills the AI is not told about for want of room", () => {
  for (let i = 10; i < 52; i++) accepted(`note${i}`);
  expect(told()).toContain("(2 more not listed)");
  expect(listSkills(workspace).byItself).toMatchObject({ told: 40, leftOut: ["note50", "note51"] });
  switchSkills([join(amcHome, "skills", "note10")], true, "asha");
  expect(listSkills(workspace).byItself).toMatchObject({ told: 40, leftOut: ["note51"] });
}, 60_000);
