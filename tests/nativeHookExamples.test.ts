import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { readHookCases, runHookCases } from "../src/extensions/nativeCommandHookCases.js";
import { defaultToolsConfig, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * HL-06: the hook examples under examples/native-hooks keep working. Each one is installed as its README says into a
 * throwaway workspace with its own AMC home (the shape of the fixtures in tests/nativeCommandHooks.test.ts), trusted, and
 * its cases file is run through the loop's own decision path; every case must pass. The after-edit example's fragment
 * must parse as a tools.yaml block, and its script must report a dirty tree by file and line, never the matched text.
 */
const EXAMPLES = resolve("examples/native-hooks");
const HOOKS = ["secret-scan", "no-eval", "module-boundaries"] as const;
const directories: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function scratch(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(dir);
  return dir;
}

/** The README's steps: copy the script under .amc/hooks/, use the fragment as hooks.json, accept its trust value. */
function installExample(name: (typeof HOOKS)[number]): string {
  const root = scratch(`amc-hook-example-${name}-`);
  vi.stubEnv("AMC_HOME", scratch("amc-hook-example-home-"));
  mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
  trustFolderForTest(root);
  copyFileSync(join(EXAMPLES, name, `${name}.cjs`), join(root, ".amc", "hooks", `${name}.cjs`));
  copyFileSync(join(EXAMPLES, name, "hooks.json"), join(root, ".amc", "hooks.json"));
  const load = loadNativeCommandHooks(root);
  if (load.status !== "untrusted") throw new Error(`example ${name}: hooks.json is ${load.status}`);
  trustNativeCommandHooks(root, load.mark);
  return root;
}

const exampleScripts = [...HOOKS.map(name => join(EXAMPLES, name, `${name}.cjs`)), join(EXAMPLES, "after-edits", "scan-changes.cjs")];

describe("HL-06 hook examples", () => {
  it.each(HOOKS)("%s: every case in its cases file passes, with cases that must be refused and cases that must pass", async (name) => {
    const root = installExample(name);
    const load = loadNativeCommandHooks(root);
    expect(load.status).toBe("trusted");
    if (load.status !== "trusted") return;
    const cases = readHookCases(join(EXAMPLES, name, "cases.json"));
    expect(cases.some(one => one.expect.decision === "deny")).toBe(true);
    expect(cases.some(one => one.expect.decision === "allow")).toBe(true);
    for (const tool of ["fs.write", "fs.edit", "apply_patch"]) expect(cases.some(one => one.tool === tool), `${name} covers ${tool}`).toBe(true);
    const results = await runHookCases(root, load, cases);
    expect(results.filter(result => result.status !== "passed").map(result => ({ id: result.id, mismatches: result.mismatches, actual: result.actual }))).toEqual([]);
  }, 60_000);

  it("every example script parses on this Node and reaches no file, process or network module except the after-edit scan", () => {
    for (const script of exampleScripts) {
      expect(spawnSync(process.execPath, ["--check", script]).status, script).toBe(0);
      const source = readFileSync(script, "utf8");
      const modules = [...source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]);
      const allowed = script.endsWith("scan-changes.cjs") ? ["node:child_process", "node:fs", "node:path"] : ["node:path"];
      expect(modules.filter(module => !allowed.includes(module!)), script).toEqual([]);
    }
  });
});

describe("HL-06 after-edit example", () => {
  const SECRET = `acme_live_${"Q".repeat(24)}`;

  it("the tools.yaml fragment parses as an afterEdits block", () => {
    const fragment = YAML.parse(readFileSync(join(EXAMPLES, "after-edits", "tools.yaml"), "utf8")) as { tools: Record<string, unknown> };
    const parsed = toolsConfigSchema.parse({ tools: { ...defaultToolsConfig().tools, ...fragment.tools } });
    expect(parsed.tools.afterEdits?.checks.map(check => check.command)).toEqual(["node tools/amc-scan-changes.cjs"]);
  });

  it("reports each finding in the changed files by file and line, exits 1, and never prints the matched text", () => {
    const tree = scratch("amc-after-edit-tree-");
    const git = (...args: string[]) => {
      const run = spawnSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd: tree, encoding: "utf8" });
      if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    };
    mkdirSync(join(tree, "src", "ui"), { recursive: true });
    writeFileSync(join(tree, "src", "ui", "old.ts"), "export const a = 1;\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    const scan = () => spawnSync(process.execPath, [join(EXAMPLES, "after-edits", "scan-changes.cjs")], { cwd: tree, encoding: "utf8" });
    expect(scan().status, "a clean tree passes").toBe(0);

    writeFileSync(join(tree, "src", "ui", "old.ts"), `export const a = 1;\nconst k = "${SECRET}";\n`);
    writeFileSync(join(tree, "src", "ui", "page.ts"), 'import { db } from "../db/client";\nconst run = eval("1");\n');
    const dirty = scan();
    expect(dirty.status).toBe(1);
    const out = `${dirty.stdout}${dirty.stderr}`;
    expect(out).toContain("src/ui/old.ts:2:");
    expect(out).toContain("src/ui/page.ts:1:");
    expect(out).toContain("src/ui/page.ts:2:");
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('eval("1")');
    expect(out).not.toContain("../db/client");
  });
});
