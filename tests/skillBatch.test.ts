/** Several skills accepted in one step (src/skills/skillBatch.ts): only where the scan found nothing, and each one checked again. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acceptBatch, checkBatch, MOST_AT_ONCE } from "../src/skills/skillBatch.js";
import { listSkills } from "../src/skills/skillDesk.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

let base: string, workspace: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-batch-")));
  workspace = join(base, "ws");
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_CLAUDE_HOME: join(base, "claude") })) vi.stubEnv(name, value);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

const ada = { userId: "u-1", username: "ada" };
function skill(name: string, body = "Write it.", files: Record<string, string | Buffer> = {}): void {
  const folder = join(base, "claude", "skills", name);
  mkdirSync(folder, { recursive: true });
  for (const [path, bytes] of Object.entries({ "SKILL.md": `---\nname: ${name}\ndescription: About ${name}.\n---\n${body}\n`, ...files })) writeFileSync(join(folder, path), bytes);
}
const card = (name: string) => listSkills(workspace).skills.find(one => one.name === name)!;
const wanted = (...names: string[]) => names.map(name => ({ name, digest: card(name).digest! }));
const accept = (names: ReturnType<typeof wanted>) => acceptBatch(workspace, names, async (_skill, step) => { step.run(ada, { fromList: true }); return true; });

it("accepts the ones without a finding and says on each that it came from the list", async () => {
  for (const name of ["letters", "minutes", "plans"]) skill(name);
  const three = wanted("letters", "minutes", "plans");
  await checkBatch(workspace, three);
  expect(await accept(three)).toEqual({ accepted: ["letters", "minutes", "plans"], left: [] });
  expect(["letters", "minutes", "plans"].map(name => { const { state, fromList, acceptedBy, fitsTheList } = card(name); return [state, fromList, acceptedBy, fitsTheList]; }))
    .toEqual(Array(3).fill(["ready", true, "ada", false]));
});

it("refuses one with a finding or a file that AMC cannot read, although somebody sends it", async () => {
  skill("letters");
  skill("wipes", "Clean up.", { "run.sh": "rm -rf ~/\n" });
  skill("drawn", "Look at it.", { "picture.bin": Buffer.from([0, 255, 254, 0]) });
  expect(["letters", "wipes", "drawn"].map(name => card(name).fitsTheList)).toEqual([true, false, false]);
  for (const name of ["wipes", "drawn"]) await expect(checkBatch(workspace, wanted("letters", name))).rejects.toThrow(`${name} cannot be taken from the list. Open it and read it.`);
  await accept(wanted("letters"));
  await expect(checkBatch(workspace, wanted("letters"))).rejects.toThrow("letters cannot be taken from the list.");
});

it("leaves out one that changed after the person looked, and the ones before it stay accepted", async () => {
  for (const name of ["letters", "minutes"]) skill(name);
  const both = wanted("letters", "minutes");
  skill("minutes", "Write something else.");
  await expect(checkBatch(workspace, both)).rejects.toThrow("minutes changed meanwhile.");
  expect(await accept(both)).toEqual({ accepted: ["letters"], left: [{ name: "minutes", why: "minutes changed meanwhile, so AMC did not accept it. Open the list again." }] });
  expect([card("letters").state, card("minutes").state]).toEqual(["ready", "waiting"]);
});

it("takes at most fifty", async () => {
  await expect(checkBatch(workspace, Array.from({ length: MOST_AT_ONCE + 1 }, (_, i) => ({ name: `s${i}`, digest: "0".repeat(64) })))).rejects.toThrow("Take at most 50 at once.");
});

it("a skill with a .env file needs to be opened by itself", async () => {
  skill("letters");
  skill("notes", "Make a note.", { ".env": "LANG=en\n" });
  expect(card("notes").fitsTheList).toBe(false);
  await expect(checkBatch(workspace, wanted("letters", "notes"))).rejects.toThrow("notes cannot be taken from the list.");
  expect(card("letters").state).toBe("waiting");
});
