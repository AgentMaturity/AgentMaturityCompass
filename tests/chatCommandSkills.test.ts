/** `/skills` and `/hooks` in the terminal chat: what works, what waits and why, and a pick goes to the AI as `/name words`. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { HOOKS_COUNT, SKILLS_COUNT } from "../src/extensions/whenItCounts.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let at: { readonly project: string; readonly home: string };
const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const skill = (name: string, about: string): string => `---\nname: ${name}\ndescription: ${about}\n---\nWrite it short.\n`;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-skills-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home); vi.stubEnv("HOME", root);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  put(join(at.project, ".amc/skills/letters/SKILL.md"), skill("letters", "Writes a letter to a customer."));
  put(join(at.home, "skills/minutes/SKILL.md"), skill("minutes", "Writes the minutes."));
  trustFolderForTest(at.project);
});
afterEach(() => { rmSync(dirname(at.project), { recursive: true, force: true }); vi.unstubAllEnvs(); });
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5" });

test("a pick from /skills goes to the AI as /name with the words behind it, and an empty line asks nothing", async () => {
  const { said, questions, problems } = await chat("/skills customer", "1 to Rosa", "/skills", "", "/skills letters", "9");
  expect(said).toContain("1. /letters  Writes a letter to a customer.");
  expect(said).toContain("1 waits for you. /skills waiting shows it.");
  expect(questions).toEqual(["/letters to Rosa"]);
  expect(problems).toEqual(["Choose a number from the list.", "failed"]);
}, 60_000);

test("/skills waiting names the skill, its reason and the command, and decides nothing", async () => {
  const { said, questions, problems } = await chat("/skills waiting", "/skills nothing-like-this", "/help all");
  expect(said).toMatch(/minutes: .+ {3}amc skills review minutes/);
  expect(said).toContain(`Decide on the page Skills, or with amc skills review in another terminal. ${SKILLS_COUNT}`);
  expect(said).toContain("No skill fits this word.");
  expect(said).toMatch(/\/skills \[word\] +Show your skills and start one/);
  expect(said).toMatch(/\/hooks +Show the hooks of this folder and yours/);
  expect([questions, problems]).toEqual([[], []]);
}, 60_000);

test("/skills shows the bundled skills and lists at most 30 matches", async () => {
  rmSync(join(at.home, "skills"), { recursive: true }); rmSync(join(at.project, ".amc/skills"), { recursive: true });
  const nothing = (await chat("/skills waiting", "/skills")).said;
  expect(nothing).toContain("No skill waits for you.");
  for (const name of ["init", "review", "security-review", "simplify"]) expect(nothing).toContain(`/${name}  `);
  for (let n = 1; n <= 31; n += 1) {
    put(join(at.project, `.amc/skills/note-${n}/SKILL.md`), skill(`note-${n}`, "A note."));
    put(join(at.home, `skills/plan-${n}/SKILL.md`), skill(`plan-${n}`, "A plan."));
  }
  const filtered = await chat("/skills note-", "", "/skills waiting");
  expect(filtered.said).toContain("1 more. Type /skills and a word to find one.");
  expect(filtered.said).toContain("1 more on the page Skills.");
  const { said } = await chat("/skills", "", "/skills waiting");
  expect(said).toContain("5 more. Type /skills and a word to find one.");
  expect(said).toContain("1 more on the page Skills.");
}, 60_000);

test("/hooks says that a hook waits, what it does and when a change counts", async () => {
  expect((await chat("/hooks")).said).toContain("on the page Hooks");
  put(join(at.project, ".amc/hooks/guard.js"), "process.exit(0);\n");
  put(join(at.project, ".amc/hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "fs.write", hooks: [{ type: "command", command: "node .amc/hooks/guard.js" }] }] } }));
  const { said, problems } = await chat("/hooks");
  expect(said).toContain("- Before the AI writes a file, AMC runs guard.js. It may refuse.");
  expect(said).toContain("Until somebody does, AMC refuses every action of an AI in this folder.");
  expect([said.includes(HOOKS_COUNT), problems]).toEqual([true, []]);
}, 60_000);

test("help lists ready skills and counts waiting and changed skills", async () => {
  const desk = await import("../src/skills/skillDesk.js");
  const original = desk.listSkills(at.project);
  const skills = ["waiting", "changed", "refused", "refused", "ready"].map(state => ({ ...original.skills[0], state, start: state === "ready" ? "/read" : null }));
  const list = vi.spyOn(desk, "listSkills").mockReturnValue({ ...original, skills } as ReturnType<typeof desk.listSkills>);
  try {
    const { said, questions } = await chat("/help");
    expect(said).toContain("Your skills: /read");
    expect(said).toContain("Skills: 2 wait for you. /skills waiting shows them.");
    expect(questions).toEqual([]);
  } finally { list.mockRestore(); }
});
