/**
 * HP-29 review L6: the organisation floor's `extensions.unreviewedSkills: false`, and the load-time re-check on a
 * person's `/name` path (a skill whose files changed between the catalog read and the load is refused).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
const flip = vi.hoisted(() => ({ after: Number.POSITIVE_INFINITY, calls: 0 }));
vi.mock("../src/skills/skillTree.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/skills/skillTree.js")>();
  // Counts digest reads; from the chosen call on, the files read as changed (a swap between the read and the load).
  const changed = (): boolean => ++flip.calls > flip.after;
  return { ...real, skillTreeDigest: (skill: Parameters<typeof real.skillTreeDigest>[0]) => (changed() ? real.TREE_CHANGED : real.skillTreeDigest(skill)),
    inspectSkillTree: (...read: Parameters<typeof real.inspectSkillTree>) => (changed() ? { digest: real.TREE_CHANGED } : real.inspectSkillTree(...read)) };
});

import { governedSkillCatalog } from "../src/skills/skillTiers.js";
import { prepareSkillTurn, workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
vi.mock("../src/skills/ready/texts.js", () => ({ READY_TASKS: [] })); // the tasks that come with AMC: tests/readyTasks.test.ts

let base: string, workspace: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-skill-floor-")));
  workspace = join(base, "ws");
  mkdirSync(join(workspace, ".git"), { recursive: true });
  mkdirSync(join(workspace, ".amc", "skills", "notes"), { recursive: true });
  writeFileSync(join(workspace, ".amc", "skills", "notes", "SKILL.md"), "---\nname: notes\ndescription: Notes\n---\nBody.\n");
  vi.stubEnv("AMC_CLAUDE_HOME", join(base, "claude"));
  vi.stubEnv("AMC_HOME", join(base, "amc-home"));
  flip.after = Number.POSITIVE_INFINITY; flip.calls = 0;
});
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });

describe("organisation floor", () => {
  it("holds an AMC skill that loads unreviewed today when the floor sets extensions.unreviewedSkills: false", () => {
    trustFolderForTest(workspace);
    expect(governedSkillCatalog(workspaceSkillRoots(workspace)).skills.map(one => one.name)).toEqual(["notes"]);
    installLayer({ extensions: { unreviewedSkills: false } });
    const catalog = governedSkillCatalog(workspaceSkillRoots(workspace));
    expect(catalog.skills).toEqual([]);
    expect(catalog.held).toEqual([expect.objectContaining({ name: "notes", state: "floor" })]);
  });
});

describe("person's /name re-check", () => {
  it("refuses a skill whose files changed between the catalog read and the load", () => {
    trustFolderForTest(workspace);
    expect(prepareSkillTurn({ workspace, prompt: "/notes go", acceptedBy: "cli" })).toMatchObject({ ok: true });
    flip.calls = 0; flip.after = 1; // the catalog's own read sees the bytes; the load-time read sees them changed
    expect((prepareSkillTurn({ workspace, prompt: "/notes go", acceptedBy: "cli" }) as { reason: string }).reason).toMatch(/changed while it was being loaded/);
  });
});
