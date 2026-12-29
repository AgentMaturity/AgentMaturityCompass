/** What AMC finds of Claude Code and Codex on this computer: names and sizes, and never a file that holds a key. */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bringPlaces, findPrograms } from "../src/importers/bringFinder.js";
import { madeUpHome, madeUpKeys, putFiles, stateOf } from "./helpers/otherPrograms.js";

const opened: string[] = [];
vi.mock("node:fs", async original => {
  const real = await original<typeof import("node:fs")>();
  const seen = (path: unknown): void => { opened.push(String(path)); };
  return { ...real,
    openSync: (...input: Parameters<typeof real.openSync>) => { seen(input[0]); return real.openSync(...input); },
    readFileSync: (...input: Parameters<typeof real.readFileSync>) => { seen(input[0]); return real.readFileSync(...input); } };
});

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-bring-find-")));
  for (const [name, value] of Object.entries({ HOME: home, AMC_HOME: join(home, "amc-home"), AMC_CLAUDE_HOME: join(home, ".claude") })) vi.stubEnv(name, value);
  // The finder may never see the home of the person who runs this test.
  for (const place of Object.values(bringPlaces())) expect(place.startsWith(home)).toBe(true);
  opened.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

const found = () => findPrograms(bringPlaces());
const program = (id: string) => found().find(one => one.id === id)!;
const namesOf = (id: string, kind: string) => program(id).items.filter(one => one.kind === kind).map(one => one.name);
const whyOf = (id: string, what: string) => program(id).stays.find(one => one.what === what)?.why;

describe("what stands on this computer", () => {
  it("lists the things of both programs by kind, with their size", () => {
    madeUpHome(home);
    expect(found().map(({ id, name }) => [id, name])).toEqual([["claude-code", "Claude Code"], ["codex", "Codex"]]);
    expect(namesOf("claude-code", "instructions")).toEqual(["CLAUDE.md", "rules/common/testing.md", "rules/style.md"]);
    expect(namesOf("claude-code", "skill")).toEqual(["large", "letters", "shared"]);
    expect(namesOf("claude-code", "command")).toEqual(["git:undo", "standup"]);
    expect(namesOf("claude-code", "tool")).toEqual(["tickets", "My Notes"]);
    expect(namesOf("claude-code", "note")).toEqual(["projects/-work-site/memory/MEMORY.md", "projects/-work-site/memory/tone.md"]);
    expect(["instructions", "skill", "command", "tool", "note"].map(kind => namesOf("codex", kind))).toEqual([["AGENTS.md"], ["shared"], ["release"], [], ["memories/work.md"]]);
    const sizes = Object.fromEntries(program("claude-code").items.map(one => [one.name, one.size]));
    expect(sizes).toMatchObject({ "rules/style.md": 16, standup: 28, tickets: null, shared: null });
    expect(sizes.large).toBeGreaterThan(3 * 1024 * 1024);
    const ids = found().flatMap(one => one.items.map(item => item.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("says each time what never comes along, and why", () => {
    madeUpHome(home);
    for (const id of ["claude-code", "codex"]) {
      expect(program(id).stays.map(one => one.what)).toEqual(expect.arrayContaining(["Keys and sign-ins", "Hooks", "What it starts by itself", "Allow rules", "Old chats"]));
      for (const { why } of program(id).stays) expect(why).toMatch(/^[A-Z].*\.$/);
    }
    expect(whyOf("codex", "Tool programs")).toContain("Ask Codex for its list first.");
    expect(whyOf("claude-code", "1 tool program of another folder")).toBeDefined();
  });

  it("opens no file but the list of tool programs, and tells no value of it", () => {
    madeUpHome(home);
    const before = stateOf(home);
    opened.length = 0; // The line above reads every file itself.
    const told = JSON.stringify(found());
    expect(opened).toEqual([join(home, ".claude.json")]);
    for (const value of Object.values(madeUpKeys)) expect(told.includes(value)).toBe(false);
    expect(stateOf(home)).toEqual(before);
  });

  it("finds nothing where neither program is", () => {
    expect(found()).toEqual([]);
    mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    expect(found()).toEqual([]);
  });

  it("takes the file with the rules that win in Codex", () => {
    putFiles(home, { ".codex/AGENTS.md": "One.\n", ".codex/AGENTS.override.md": "Two.\n" });
    expect(namesOf("codex", "instructions")).toEqual(["AGENTS.override.md"]);
  });
});

describe("what AMC cannot read", () => {
  it("says so and does not look like nothing", () => {
    putFiles(home, { ".claude/CLAUDE.md": "One.\n", ".claude.json": "{ not json", "elsewhere/x/SKILL.md": "Text.\n" });
    symlinkSync(join(home, "elsewhere"), join(home, ".claude", "skills"));
    mkdirSync(join(home, ".claude", "commands"));
    chmodSync(join(home, ".claude", "commands"), 0o000);
    try {
      expect(program("claude-code").items.map(one => one.name)).toEqual(["CLAUDE.md"]);
      expect(whyOf("claude-code", "skills")).toBe("It is a link, and AMC does not follow links.");
      expect(whyOf("claude-code", "commands")).toBe("AMC could not open it.");
      expect(whyOf("claude-code", "Tool programs")).toBe("AMC could not read the file .claude.json, which names them.");
    } finally { chmodSync(join(home, ".claude", "commands"), 0o755); }
  });

  it("does not follow a link in the place of the whole folder", () => {
    putFiles(home, { ".claude/CLAUDE.md": "One.\n" });
    renameSync(join(home, ".claude"), join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), join(home, ".claude"));
    expect(program("claude-code")).toMatchObject({ items: [], stays: [{ what: "Everything in .claude", why: "It is a link, and AMC does not follow links." }] });
  });

  it("leaves a linked shared folder out of Codex", () => {
    putFiles(home, { ".codex/AGENTS.md": "Read.", "elsewhere/skills/note/SKILL.md": "Outside." });
    symlinkSync(join(home, "elsewhere"), join(home, ".agents"));
    expect(namesOf("codex", "skill")).toEqual([]);
    expect(whyOf("codex", ".agents")).toContain("link");
  });

  it("lists all the things so a person can choose a later batch", () => {
    putFiles(home, Object.fromEntries(Array.from({ length: 1_003 }, (_, n) => [`.claude/commands/c${String(n).padStart(4, "0")}.md`, "Text.\n"])));
    const { items } = program("claude-code");
    expect([items.length, items.at(-1)!.name]).toEqual([1_003, "c1002"]);
  });
});

import { folderThings } from "../src/importers/bringFolder.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

it.each(["waiting", "trusted", "linked"])("folderThings counts Claude settings and files when %s", kind => {
  const project = join(home, "work");
  mkdirSync(project);
  const source = kind === "linked" ? join(home, "other") : project;
  putFiles(source, {
    ".claude/agents/reader.md": "Read.",
    ".claude/skills/format/SKILL.md": "Format.",
    ".claude/commands/sort.md": "Sort.",
    ".claude/settings.json": JSON.stringify({ permissions: { deny: ["Bash(git push:*)"] },
      hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "sh guard.sh" }] }] } })
  });
  if (source !== project) {
    symlinkSync(join(source, ".claude"), join(project, ".claude"), "dir");
    expect(folderThings(project)).toEqual({ trusted: false, helpers: 0, skills: 0, commands: 0, hooks: 0, rules: 0, settings: false });
  }
  if (kind !== "waiting") trustFolderForTest(project);
  const count = kind === "linked" ? 0 : 1, openedSettings = kind === "trusted" ? 1 : 0;
  expect(folderThings(project)).toEqual({ trusted: kind !== "waiting", helpers: count, skills: count, commands: count,
    hooks: openedSettings, rules: openedSettings, settings: kind === "waiting" });
});

it("counts personal Claude files in the home folder", () => {
  const personal = join(home, "personal");
  putFiles(personal, {
    "agents/reader.md": "Read.",
    "skills/format/SKILL.md": "Format.",
    "commands/sort.md": "Sort.",
    "settings.json": JSON.stringify({ permissions: { deny: ["Bash(git push:*)"] } })
  });
  symlinkSync(personal, join(home, ".claude"), "dir");
  trustFolderForTest(home);
  expect(folderThings(home)).toEqual({ trusted: true, helpers: 1, skills: 1, commands: 1, hooks: 0, rules: 1, settings: false });
});

it("counts project hooks from Codex on their own", () => {
  const project = join(home, "work");
  putFiles(project, { ".codex/hooks.json": JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "apply_patch", hooks: [{ type: "command", command: "sh guard.sh" }] }] }
  }) });
  trustFolderForTest(project);
  expect(folderThings(project)).toEqual({ trusted: true, helpers: 0, skills: 0, commands: 0, hooks: 1, rules: 0, settings: false });
});
