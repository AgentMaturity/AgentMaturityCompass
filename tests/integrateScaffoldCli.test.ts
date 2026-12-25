import { afterEach, expect, test, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as registry from "../src/adapters/registry.js";
import * as templates from "../src/setup/integrationScaffold.js";
import { integrateScaffoldCli } from "../src/setup/integrateScaffoldCli.js";
import { integrateAdapterHint } from "../src/setup/integrateAdapterHint.js";

let dir: string | undefined;
function temporary() {
  dir = mkdtempSync(join(tmpdir(), "amc-scaffold-"));
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});
function run(framework: string, destination?: string) {
  const lines: string[] = [];
  const code = integrateScaffoldCli(framework, destination, line => lines.push(line));
  return { code, output: lines.join("\n") };
}

test.each(["langchain", "crewai", "autogen"])("%s prints a real recipe for an existing adapter", framework => {
  const lines = integrateAdapterHint(framework)!.join("\n");
  const ids = Array.from(lines.matchAll(/amc adapters run --agent default --adapter ([a-z-]+) -- (?:python3|node) /g), match => match[1]);
  expect(ids).toEqual(framework === "langchain" ? ["langchain-python", "langchain-node"] : [framework + "-cli"]);
  expect(ids.every(id => registry.hasBuiltInAdapter(id!))).toBe(true);
  expect(lines).toMatch(/process.*output.*requests.*gateway/i);
  expect(lines).not.toMatch(/configured|import |@amc\//);
  expect(run(framework).output).toContain(lines);
  if (framework !== "langchain") {
    const root = temporary();
    expect(run(framework, root).code).toBe(1);
    expect(readdirSync(root)).toEqual([]);
  }
  vi.spyOn(registry, "hasBuiltInAdapter").mockReturnValue(false);
  expect(integrateAdapterHint(framework)).toBeNull();
});

test("only an explicit directory writes files and unknown names fail", () => {
  const root = temporary();
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const preview = run("express");
  expect(preview).toMatchObject({ code: 0 });
  expect(preview.output).toContain("--output-dir");
  expect(run("typo", root)).toMatchObject({ code: 1, output: expect.stringContaining("Unknown framework") });
  expect(run("express", "").code).toBe(1);
  expect(integrateAdapterHint("__proto__")).toBeNull();
  expect(readdirSync(root)).toEqual([]);
});

test.each([...templates.listAvailableFrameworks().map(f => f.id), "custom" as const])(
  "%s writes only the advertised files and states the lease requirement", framework => {
    const root = temporary();
    const result = run(framework, join(root, "app"));
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/bridge.*valid lease/i);
    expect(result.output).not.toMatch(/@anthropic-ai\/|when available/i);
    if (framework === "langchain") expect(result.output).toContain("--adapter langchain-python");
    for (const file of templates.generateScaffold(framework).files) {
      const name = join(root, "app", file.path);
      expect(readFileSync(name, "utf8")).toBe(file.content);
      expect(result.output).toContain(name);
      if (process.platform !== "win32") expect(statSync(name).mode & 0o077).toBe(0);
    }
  }
);

test("checks even the last target before any writes", () => {
  const root = temporary();
  const [first, second] = templates.generateScaffold("express").files;
  const collision = join(root, second!.path);
  mkdirSync(dirname(collision), { recursive: true });
  writeFileSync(collision, "mine");
  expect(run("express", root)).toMatchObject({ code: 1, output: expect.stringContaining(collision) });
  expect(existsSync(join(root, first!.path))).toBe(false);
  expect(readFileSync(collision, "utf8")).toBe("mine");
});

test.each(["/bad", "../bad", "other/../bad", "..\\bad", "C:\\bad"])("refuses %s in a template path", path => {
  const root = temporary();
  const scaffold = templates.generateScaffold("express");
  scaffold.files[1]!.path = path;
  vi.spyOn(templates, "generateScaffold").mockReturnValue(scaffold);
  expect(run("express", root).code).toBe(1);
  expect(readdirSync(root)).toEqual([]);
});

test.skipIf(process.platform === "win32")("never follows an output link or a dangling target", () => {
  const root = temporary();
  const outside = join(root, "elsewhere");
  mkdirSync(outside);
  symlinkSync(outside, join(root, "src"), "dir");
  expect(run("express", root).code).toBe(1);
  expect(run("fastapi", join(root, "src", "new")).code).toBe(1);
  const [first, second] = templates.generateScaffold("express").files;
  const target = join(root, "separate", second!.path);
  mkdirSync(dirname(target), { recursive: true });
  symlinkSync(join(outside, "missing"), target);
  expect(run("express", join(root, "separate")).code).toBe(1);
  expect(existsSync(join(root, "separate", first!.path))).toBe(false);
  expect(readdirSync(outside)).toEqual([]);
});
