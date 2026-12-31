import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Command } from "commander";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { registerAutomationCommands } from "../src/cli-automation-commands.js";
import * as proxy from "../src/cli/throughProxy.js";
import * as change from "../src/review/changeText.js";
import { workFolder } from "../src/setup/homeFolder.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { askFolder } from "./helpers/askFolder.js";
import { openFence, type Fenced } from "./helpers/openFence.js";

const confirm = vi.hoisted(() => vi.fn());
vi.mock("inquirer", async original => {
  const real = await original<typeof import("inquirer")>();
  return { ...real, default: { ...real.default, createPromptModule: () => confirm } };
});

const here = askFolder();
const check = (): string => process.platform === "win32" ? `cd /d "${here.folder}" && amc session check` : `cd '${here.folder}' && amc session check`;
beforeEach(() => {
  here.person(true);
  vi.spyOn(proxy, "proxyEnvironment").mockReturnValue(process.env);
  vi.spyOn(proxy, "ranThroughProxy").mockReturnValue(false);
  confirm.mockReset().mockResolvedValue({ there: true });
  const part = join(here.folder, "part two");
  mkdirSync(part);
  process.chdir(part);
});

async function run(command: "ask" | "review", ...words: string[]) {
  const program = new Command().exitOverride(), code = process.exitCode, argv = process.argv;
  const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    program.hook("preAction", async (_, action) => {
      const folder = await workFolder(action.name());
      if (folder) process.chdir(folder);
    });
    registerAutomationCommands(program, vi.fn());
    await program.parseAsync([command, "--ai", "ollama/small", "--base-url", here.ai.url, ...words], { from: "user" });
    return { errors: errors.mock.calls.flat().join("\n"), out: out.mock.calls.map(call => String(call[0])).join(""), code: process.exitCode };
  } finally {
    process.argv = argv;
    process.exitCode = code;
    errors.mockRestore();
    out.mockRestore();
  }
}

test("ask takes named files and quoted mentions from the folder where the question was typed", async () => {
  writeFileSync(join(here.folder, "notes.txt"), "top level");
  writeFileSync("notes.txt", "part level");
  writeFileSync("my notes.txt", "first\nsecond\n");
  mkdirSync("items");
  writeFileSync("items/item.txt", "body");
  const question = 'Read @"my notes.txt:2" and @items/ for @someone';
  const answer = await run("ask", "--file", "notes.txt", question);
  expect(answer.code, answer.errors).toBe(0);
  expect(answer.errors).toContain(`Check it: ${check()} `);
  expect(process.cwd()).toBe(here.folder);
  const message = here.ai.sent[0]!.messages.find(one => one.content.startsWith(question))!.content;
  expect(message).toContain("part level");
  expect(message).toContain("second");
  expect(message).toContain("item.txt");
  expect(message).not.toMatch(/top level|first|body/);
  expect(message).not.toContain(here.folder);
  expect(answer.errors).toContain("Attached part two/notes.txt (1 line).");
  expect(answer.errors).toContain("Attached @part two/my notes.txt:2 (1 line).");
  expect(answer.errors).not.toMatch(/home folder|someone/);
});

test("ask takes a picture and a shape beside the person", async () => {
  writeFileSync("view.png", Buffer.from(IMAGE_PNG_BASE64, "base64"));
  writeFileSync("shape.json", '{"type":"object"}');
  here.ai.replies = ["{}"];
  const answer = await run("ask", "--image", "view.png", "--shape", "shape.json", "Describe");
  expect(answer.code, answer.errors).toBe(0);
  expect(answer.errors).toContain(`Check it: ${check()} `);
  expect(answer.out).toBe("{}\n");
  expect(answer.errors).toContain("Attached the picture part two/view.png.");
  expect(JSON.stringify(here.ai.sent[0])).toContain(IMAGE_PNG_BASE64);
});

test("the check in JSON names the folder of the record and the whole number", async () => {
  const answer = await run("ask", "--json", "Hello");
  expect(answer.code, answer.errors).toBe(0);
  const record = JSON.parse(answer.out) as { record: string; check: string };
  expect(record.check).toBe(`${check()} ${record.record}`);
});

test("ask names the folder of a PDF when it takes the words along", async () => {
  const reader = await import("../src/documents/pdfWords.js");
  vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
  vi.spyOn(reader, "pdfWords").mockResolvedValue({ text: "Price list", pages: 1, read: 1 });
  writeFileSync("brief.pdf", "%PDF-1.7\n%%EOF");
  const answer = await run("ask", "--file", "brief.pdf", "Read");
  expect(answer.code, answer.errors).toBe(0);
  expect(answer.errors).toContain("Attached part two/brief.pdf. Only its words go along (1 page).");
  expect(here.ai.sent[0]!.messages.some(one => one.content.includes("Price list"))).toBe(true);
});

test("ask checks files against the chosen workspace", async () => {
  writeFileSync(join(here.folder, ".env"), "private");
  const outside = join(process.env.AMC_HOME!, "outside.txt");
  writeFileSync(outside, "outside");
  const answer = await run("ask", "--file", "../.env", "--file", relative(process.cwd(), outside), "--file", "//remote/file", "Describe");
  expect(answer.errors).toContain("environment or credential file");
  expect(answer.errors).toContain("lies outside this folder");
  expect(answer.errors).toContain("can lie on another computer");
  expect(here.ai.sent).toEqual([]);
});

test("ask names a file by its whole path when the person did", async () => {
  const outside = join(process.env.AMC_HOME!, "outside.txt"), inside = join(process.cwd(), "notes.txt");
  writeFileSync(outside, "outside");
  writeFileSync(inside, "part level");
  const refused = await run("ask", "--file", outside, "Describe");
  expect(refused.errors).toContain(`Not attached: ${outside} lies outside this folder`);
  process.chdir(join(here.folder, "part two"));
  const answer = await run("ask", `Describe @"${inside}" and @"${outside}"`);
  expect(answer.errors).toContain(`Attached @${inside} (1 line).`);
  expect(answer.errors).toContain(`Not attached: @${outside} lies outside this folder`);
  expect(answer.errors).not.toContain("../");
  expect(here.ai.sent[0]!.messages.map(one => one.content).join("\n")).toContain("part level");
});

test("ask points to --file for names with a quote", async () => {
  const answer = await run("ask", 'Read @my"notes.txt');
  expect(answer.errors).toContain("Name the file with --file");
  expect(here.ai.sent).toEqual([]);
});

test("a folder without a question is read from the place where it was named", async () => {
  mkdirSync("items");
  const answer = await run("ask", "--file", "items");
  expect(answer.errors).toContain("part two/items is a folder");
  expect(here.ai.sent).toEqual([]);
});

test("review reads a diff beside the person", async () => {
  writeFileSync("draft.diff", "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-one\n+two\n");
  here.ai.replies = [sent => `VERDICT ${/VERDICT ([0-9a-f]{32}) CLEAN/.exec(sent.messages[0]!.content)![1]} CLEAN`];
  const answer = await run("review", "--diff", "draft.diff");
  expect(answer.code, answer.errors).toBe(0);
  expect(answer.errors).toContain(`Check it: ${check()} `);
  expect(here.ai.sent[0]!.messages.at(-1)!.content).toContain("+two");
});

test("review gives Git the names as seen from the chosen workspace", async () => {
  const git = vi.spyOn(change, "changeFromGit").mockResolvedValue({ text: "", unknown: [], tooLarge: [], more: false });
  writeFileSync("notes.txt", "part");
  const answer = await run("review", "--", ".", "notes.txt");
  expect(git).toHaveBeenCalledWith(here.folder, expect.objectContaining({ paths: ["part two", "part two/notes.txt"] }));
  expect(answer.code, answer.errors).toBe(0);
  expect(here.ai.sent).toEqual([]);
});

test.each([undefined, "main"])("review without names asks Git about the starting folder (against %s)", async against => {
  const git = vi.spyOn(change, "changeFromGit").mockResolvedValue({ text: "", unknown: [], tooLarge: [], more: false });
  const answer = await run("review", ...(against ? ["--against", against] : []));
  expect(git).toHaveBeenCalledExactlyOnceWith(here.folder, expect.objectContaining({ paths: ["part two"], against }));
  expect(answer.code, answer.errors).toBe(0);
  expect(here.ai.sent).toEqual([]);
});

describe("a project with its own Git below the chosen workspace", () => {
  const real = change.changeFromGit;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" });
  /** One commit with this file, and then a change in it. */
  const project = (folder: string, name: string) => {
    git(folder, "init", "-q", "-b", "main", ".");
    writeFileSync(join(folder, name), "before\n");
    git(folder, "add", name);
    git(folder, "commit", "-qm", "first");
    writeFileSync(join(folder, name), `after in ${name}\n`);
  };
  /** Real Git, without the fence, because not every computer has one. */
  const asked: Fenced[] = [];
  const review = async (...words: string[]) => {
    asked.splice(0);
    vi.spyOn(change, "changeFromGit").mockImplementation((folder, wanted) => real(folder, { ...wanted, backend: openFence(asked) }));
    here.ai.replies = [sent => `VERDICT ${/VERDICT ([0-9a-f]{32}) CLEAN/.exec(sent.messages[0]!.content)![1]} CLEAN`];
    const answer = await run("review", ...words);
    return { ...answer, got: here.ai.sent.map(one => one.messages.at(-1)!.content).join("\n") };
  };

  test.each([["has no Git", () => undefined], ["does not know it", () => { project(here.folder, "outer.txt"); }],
    ["ignores it", () => { project(here.folder, "outer.txt"); writeFileSync(join(here.folder, ".gitignore"), "part two/\n.amc/\n"); }]])("review reads its change when the folder above %s", async (_, above) => {
    project(process.cwd(), "code.js");
    above();
    for (const words of [[], ["--", "code.js"], ["--against", "main"]]) {
      process.chdir(join(here.folder, "part two"));
      here.ai.sent.splice(0);
      const answer = await review(...words);
      expect(answer.out, answer.errors).toBe("The AI found nothing to repair in 1 file. This is advice; it approves nothing.\n");
      expect(answer.got).toContain("+after in code.js");
      expect(answer.got).not.toContain("outer.txt");
      expect(asked.length).toBeGreaterThan(0);
      for (const one of asked) expect(one.closed).toEqual([join(here.folder, ".amc")]);
      expect(process.cwd()).toBe(here.folder);
    }
  });

  test.each(["../outer.txt", "../", ".."])("review takes a name that leads out of the project from the folder above (%s)", async name => {
    project(process.cwd(), "code.js");
    project(here.folder, "outer.txt");
    const answer = await review("--", name);
    expect(answer.got, answer.errors).toContain("+after in outer.txt");
    expect(answer.got).not.toContain("code.js");
  });

  test("review keeps files at home whose folder is closed in the chosen workspace", async () => {
    mkdirSync("secrets");
    process.chdir("secrets");
    project(process.cwd(), "code.js");
    const answer = await review();
    expect(answer.errors).toContain("AMC sent nothing of 1 file");
    expect(here.ai.sent).toEqual([]);
  });

  test("review says how a file with a change is named from where the person is", async () => {
    project(process.cwd(), "code.js");
    writeFileSync("draft.diff", "diff --git a/a.ts b/a.ts\n");
    git(process.cwd(), "add", "draft.diff");
    git(process.cwd(), "commit", "-qm", "second");
    expect((await review("--", "draft.diff")).errors).toContain("amc review --diff draft.diff");
  });
});
