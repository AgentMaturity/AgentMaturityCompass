import { appendFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync, utimesSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig, validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import type { ToolPipeline } from "../src/tools/toolPipeline.js";
// Grep and glob run in a built worker, so these load from dist at run time; their types come from src so the type check needs no build.
const { ToolRegistry } = await import(new URL("../dist/tools/toolRegistry.js", import.meta.url).href) as typeof import("../src/tools/toolRegistry.js");
const { ToolPipeline: ToolPipelineImpl } = await import(new URL("../dist/tools/toolPipeline.js", import.meta.url).href) as typeof import("../src/tools/toolPipeline.js");
const { searchTools } = await import(new URL("../dist/tools/builtin/searchTools.js", import.meta.url).href) as typeof import("../src/tools/builtin/searchTools.js");

/**
 * Search is capped, and every cap says what it dropped.
 *
 * A truncated result that does not admit to being truncated is a claim about
 * the codebase nobody checked: the model concludes "there are three matches"
 * when there were four hundred, and acts on it.
 *
 * Three caps rather than one, because each defeats the others on its own. A
 * match limit is defeated by a single 50 MB minified line; a byte limit lets a
 * million one-character matches through; a file limit says nothing about
 * either.
 */
const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function harness(): {
  workspace: string;
  run: (name: string, args: Record<string, unknown>) => ReturnType<ToolPipeline["execute"]>;
} {
  const workspace = mkdtempSync(join(tmpdir(), "amc-search-"));
  dirs.push(workspace);
  const registry = new ToolRegistry();
  for (const tool of searchTools()) registry.define(tool);
  const pipeline = new ToolPipelineImpl({ registry, workspace });
  return {
    workspace,
    run: (name, args) => pipeline.execute({ name, agentId: "alice", arguments: args, requestedMode: "EXECUTE" })
  };
}

function write(workspace: string, relative: string, content: string): void {
  const full = join(workspace, relative);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

const execFileAsync = promisify(execFile);

/** A broken regex or missing worker termination must fail without hanging Vitest. */
async function isolatedSearch(workspace: string, args: Record<string, unknown>, cancelAfterMs?: number, name = "grep"): Promise<{
  result: { ok: boolean; output: string; timedOut?: boolean };
  ticks: number;
  elapsed: number;
}> {
  const modulePath = fileURLToPath(new URL("../dist/tools/builtin/searchTools.js", import.meta.url));
  const source = `
    import { pathToFileURL } from "node:url";
    const { searchTools } = await import(pathToFileURL(${JSON.stringify(modulePath)}).href);
    const controller = new AbortController();
    let ticks = 0;
    const heartbeat = setInterval(() => { ticks += 1; }, 5);
    const cancelAfterMs = ${JSON.stringify(cancelAfterMs ?? null)};
    if (cancelAfterMs === -1) controller.abort();
    const cancellation = cancelAfterMs !== null && cancelAfterMs >= 0
      ? setTimeout(() => controller.abort(), cancelAfterMs) : undefined;
    const started = performance.now();
    const result = await searchTools().find(tool => tool.name === ${JSON.stringify(name)}).body({
      workspace: ${JSON.stringify(workspace)}, arguments: ${JSON.stringify(args)}, signal: controller.signal
    });
    clearInterval(heartbeat);
    clearTimeout(cancellation);
    console.log(JSON.stringify({ result, ticks, elapsed: performance.now() - started }));
  `;
  const child = await execFileAsync(process.execPath, ["--input-type=module", "--eval", source], {
    timeout: 3_000,
    maxBuffer: 100_000
  });
  return JSON.parse(child.stdout) as { result: { ok: boolean; output: string; timedOut?: boolean }; ticks: number; elapsed: number };
}

/** A folder with a signed list whose rows are these. Everything else is as in `harness`. */
function signedFolder(rows: readonly object[]): ReturnType<typeof harness> {
  const h = harness();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "search-rules-fixture");
  vi.stubEnv("AMC_HOME", join(h.workspace, "..", `${h.workspace.split("/").at(-1)}-home`));
  dirs.push(process.env.AMC_HOME!);
  initWorkspace({ workspacePath: h.workspace, trustBoundaryMode: "isolated" });
  initToolsConfig(h.workspace, { tools: { ...defaultToolsConfig().tools, allowedTools: rows as never } });
  write(h.workspace, "a.txt", "a WORD\n");
  write(h.workspace, "private/b.txt", "b WORD\n");
  write(h.workspace, "hidden/c.txt", "c WORD\n");
  write(h.workspace, ".env", "KEY=WORD\n");
  return h;
}
const LEFT_OUT = "Files like these usually hold keys, or this chat may not read them.]";
const lines = async (h: ReturnType<typeof harness>, args: object = {}): Promise<string[]> => (await h.run("grep", { pattern: "WORD", path: ".", ...args })).output.split("\n");

describe("a text search keeps to the files that may be read", () => {
  it("leaves files that usually hold keys out, also without any rules, and says how many", async () => {
    const h = harness();
    for (const name of ["a.txt", ".env", "deep/.env.local", "deep/server.key", "secrets/x.txt", "ID_RSA"]) write(h.workspace, name, "WORD\n");
    symlinkSync(join(h.workspace, ".env"), join(h.workspace, "link.txt"));
    expect(await lines(h)).toEqual(["a.txt:1:WORD", `[amc: 5 files were not searched. ${LEFT_OUT}`]);
    expect(await lines(h, { path: "deep", pattern: "nothing" })).toEqual(["[amc: no matches for nothing]", `[amc: 2 files were not searched. ${LEFT_OUT}`]);
    expect(await lines(h, { include: "**/*.txt" }), "only files that the search asked for are counted").toEqual(["a.txt:1:WORD", `[amc: 1 file was not searched. ${LEFT_OUT}`]);
    expect(await lines(h, { mode: "files" })).toEqual(["a.txt", `[amc: 5 files were not searched. ${LEFT_OUT}`]);
  });

  it("does not open what the signed list closes to fs.read or to grep, and the caller cannot change that", async () => {
    const h = signedFolder([{ name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./**"] }, deny: { paths: ["private/**"] } },
      { name: "grep", actionClass: "READ_ONLY", allow: { paths: ["./**"] }, deny: { paths: ["hidden/**"] } }]);
    expect(await lines(h)).toEqual(["a.txt:1:a WORD", expect.stringMatching(/files were not searched/)]);
    expect(await lines(h, { rules: [] })).toEqual(await lines(h));
    expect((await lines(h, { path: "private" }))[0]).toBe("[amc: no matches for WORD]");
  });

  it("searches the whole folder with today's starting list, and a plain row of an owner needs no path", async () => {
    const h = signedFolder(startingToolsConfig().tools.allowedTools);
    expect((await lines(h)).slice(0, 3)).toEqual(["a.txt:1:a WORD", "hidden/c.txt:1:c WORD", "private/b.txt:1:b WORD"]);
    const row = startingToolsConfig().tools.allowedTools.find(({ name }) => name === "grep")!;
    expect(validateToolRequest({ workspace: h.workspace, tool: row, args: { pattern: "WORD", path: "." } }).ok).toBe(true);
    expect(validateToolRequest({ workspace: h.workspace, tool: row, args: { pattern: "WORD" } })).toMatchObject({ ok: false, reason: "path is required" });
    expect(validateToolRequest({ workspace: h.workspace, tool: { name: "grep", actionClass: "READ_ONLY" }, args: { pattern: "WORD" } }).ok).toBe(true);
  });

  it("searches nothing when the list does not verify, or is gone", async () => {
    const h = signedFolder(startingToolsConfig().tools.allowedTools), list = join(h.workspace, ".amc", "tools.yaml");
    appendFileSync(list, "# one more line\n");
    expect(await lines(h)).toEqual(["[amc: The rules of this folder could not be checked. Nothing was searched.]"]);
    rmSync(list);
    expect(await lines(h)).toEqual(["[amc: The rules of this folder could not be checked. Nothing was searched.]"]);
  });
});

describe("glob", () => {
  it("matches across directories with a globstar", async () => {
    const h = harness();
    write(h.workspace, "src/a.ts", "");
    write(h.workspace, "src/deep/b.ts", "");
    write(h.workspace, "src/c.js", "");

    const outcome = await h.run("glob", { pattern: "**/*.ts" });
    expect(outcome.output).toContain("src/a.ts");
    expect(outcome.output).toContain("src/deep/b.ts");
    expect(outcome.output, "a .js file is not a .ts file").not.toContain("c.js");
  });

  it("treats regex metacharacters in a pattern as literal", async () => {
    // `a.ts` as a regex would match `axts`. A glob is not a regex, and a
    // pattern silently reinterpreted as one matches the wrong files quietly.
    const h = harness();
    write(h.workspace, "a.ts", "");
    write(h.workspace, "axts", "");

    const outcome = await h.run("glob", { pattern: "a.ts" });
    expect(outcome.output).toContain("a.ts");
    expect(outcome.output).not.toContain("axts");
  });

  it("says how many matches it did not show", async () => {
    const h = harness();
    for (let i = 0; i < 30; i += 1) write(h.workspace, `f${i}.txt`, "");

    const outcome = await h.run("glob", { pattern: "*.txt", maxResults: 5 });
    expect(outcome.output).toContain("25 more matches not shown");
  });

  it("says plainly when nothing matched", async () => {
    const h = harness();
    write(h.workspace, "a.ts", "");
    const outcome = await h.run("glob", { pattern: "*.rs" });
    expect(outcome.output).toContain("no files match");
  });
});

describe("grep", () => {
  it("reports path, line number and the matching line", async () => {
    const h = harness();
    write(h.workspace, "src/a.ts", "one\nNEEDLE here\nthree\n");

    const outcome = await h.run("grep", { pattern: "NEEDLE" });
    expect(outcome.output).toContain("src/a.ts:2:NEEDLE here");
  });

  it("narrows to an include glob", async () => {
    const h = harness();
    write(h.workspace, "a.ts", "NEEDLE");
    write(h.workspace, "b.md", "NEEDLE");

    const outcome = await h.run("grep", { pattern: "NEEDLE", include: "*.ts" });
    expect(outcome.output).toContain("a.ts");
    expect(outcome.output).not.toContain("b.md");
  });

  it("times out catastrophic regexes while the main event loop stays responsive", async () => {
    const h = harness();
    write(h.workspace, "slow.txt", `${"a".repeat(50_000)}b`);

    const outcome = await isolatedSearch(h.workspace, { pattern: "(a+)+$", timeoutMs: 150 });
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.output).toContain("search exceeded 150 ms; results incomplete");
    expect(outcome.result.timedOut).toBe(true);
    expect(outcome.elapsed).toBeLessThan(1_500);
    expect(outcome.ticks).toBeGreaterThan(2);
  });

  it("cancels and terminates a worker blocked inside a regex", async () => {
    const h = harness();
    write(h.workspace, "slow.txt", `${"a".repeat(50_000)}b`);

    const outcome = await isolatedSearch(h.workspace, { pattern: "(a+)+$", timeoutMs: 2_000 }, 150);
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.output).toContain("search cancelled; results incomplete");
    expect(outcome.elapsed).toBeLessThan(1_500);
    expect(outcome.ticks).toBeGreaterThan(2);
  });

  it("refuses an already cancelled search", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "NEEDLE");
    const outcome = await isolatedSearch(h.workspace, { pattern: "NEEDLE" }, -1);
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.output).toContain("search cancelled; results incomplete");
    expect(outcome.result.output).not.toContain("a.txt:1:NEEDLE");
  });

  it("caps total input bytes even when there are no matches", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "x".repeat(60));
    write(h.workspace, "b.txt", "x".repeat(60));
    write(h.workspace, "c.txt", "NEEDLE");
    const outcome = await h.run("grep", { pattern: "NEEDLE", maxScannedBytes: 100 });
    expect(outcome.output).toContain("stopped at 100 bytes scanned; results incomplete");
    expect(outcome.output).not.toContain("c.txt:1:NEEDLE");
    expect(outcome.output).not.toContain("no matches");
  });

  it("honours an explicit case-insensitive flag", async () => {
    const h = harness();
    write(h.workspace, "upper.txt", "NEEDLE");
    expect((await h.run("grep", { pattern: "needle" })).output).toContain("no matches");
    expect((await h.run("grep", { pattern: "needle", caseInsensitive: true })).output).toContain("upper.txt:1:NEEDLE");
  });

  it("stops at the match cap and says more exist", async () => {
    const h = harness();
    write(h.workspace, "many.txt", "hit\n".repeat(50));

    const outcome = await h.run("grep", { pattern: "hit", maxResults: 5 });
    expect(outcome.output).toContain("stopped at 5 matches");
    expect(outcome.output.split("\n").filter((l) => l.includes("many.txt")).length).toBe(5);
  });

  it("stops at the BYTE cap even when the match count is low", async () => {
    // One enormous line defeats a match limit entirely. Without a byte bound,
    // "maxResults: 100" is not a bound on anything the model has to read.
    const h = harness();
    write(h.workspace, "wide.txt", `${"NEEDLE".padEnd(50_000, "x")}\n`.repeat(20));

    const outcome = await h.run("grep", { pattern: "NEEDLE", maxResults: 100, maxBytes: 2_000 });
    expect(Buffer.byteLength(outcome.output, "utf8")).toBeLessThan(6_000);
    expect(outcome.output).toContain("stopped at 2000 bytes");
  });

  it("clips a very long line rather than emitting it whole", async () => {
    const h = harness();
    write(h.workspace, "wide.txt", `${"NEEDLE".padEnd(20_000, "x")}\n`);

    const outcome = await h.run("grep", { pattern: "NEEDLE" });
    expect(outcome.output).toContain("line clipped");
    expect(outcome.output.length, "the clip is what keeps one line from being the whole budget").toBeLessThan(2_000);
  });

  it("skips binary files", async () => {
    const h = harness();
    // A NUL byte plus a REAL occurrence of the search string. The previous
    // fixture interleaved the NUL inside the word, so grep would not have
    // matched it even with the binary check removed.
    writeFileSync(
      join(h.workspace, "blob.bin"),
      Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from("NEEDLE in a binary")])
    );
    write(h.workspace, "text.txt", "NEEDLE");

    const outcome = await h.run("grep", { pattern: "NEEDLE" });
    expect(outcome.output).toContain("text.txt");
    expect(outcome.output, "a NUL byte means this is not text to quote at a model").not.toContain("blob.bin");
  });

  it("refuses an invalid regular expression instead of matching nothing", async () => {
    // Silently returning "no matches" for a broken pattern would have the
    // model conclude the codebase lacks something it never searched for.
    const h = harness();
    write(h.workspace, "a.txt", "hello");
    const outcome = await h.run("grep", { pattern: "([unclosed" });

    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("invalid search pattern");
  });

  it("says plainly when there are no matches", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "hello");
    expect((await h.run("grep", { pattern: "ABSENT" })).output).toContain("no matches");
  });
});

describe("the walk stays inside the workspace", () => {
  it("does not follow a symlinked directory out of the workspace", async () => {
    // A link pointing outside would let search read exactly what the
    // workspace bound exists to keep out.
    const h = harness();
    const outside = mkdtempSync(join(tmpdir(), "amc-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.txt"), "OUTSIDE-SECRET");
    symlinkSync(outside, join(h.workspace, "escape"));
    write(h.workspace, "inside.txt", "fine");

    const globbed = await h.run("glob", { pattern: "**/*.txt" });
    expect(globbed.output).toContain("inside.txt");
    expect(globbed.output).not.toContain("secret.txt");

    const grepped = await h.run("grep", { pattern: "OUTSIDE-SECRET" });
    expect(grepped.output, "the search must not read through the link").toContain("no matches");
  });

  it("does not return a symlinked FILE that points outside", async () => {
    // A link to a file is as much a way out as a link to a directory: glob
    // returning it would hand the model a path that fs.read then refuses, and
    // any consumer walking the list itself would read straight through.
    const h = harness();
    const outside = mkdtempSync(join(tmpdir(), "amc-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.txt"), "OUTSIDE-SECRET");
    symlinkSync(join(outside, "secret.txt"), join(h.workspace, "innocent.txt"));
    write(h.workspace, "real.txt", "fine");

    const outcome = await h.run("glob", { pattern: "*.txt" });
    expect(outcome.output).toContain("real.txt");
    expect(outcome.output, "a link is not a file in this workspace").not.toContain("innocent.txt");
  });

  it("skips directories that are never worth walking", async () => {
    const h = harness();
    write(h.workspace, "node_modules/pkg/index.js", "NEEDLE");
    write(h.workspace, ".git/config", "NEEDLE");
    write(h.workspace, "src/real.ts", "NEEDLE");

    const outcome = await h.run("grep", { pattern: "NEEDLE" });
    expect(outcome.output).toContain("src/real.ts");
    expect(outcome.output).not.toContain("node_modules");
    expect(outcome.output).not.toContain(".git");
  });
});

describe("repository ignore files", () => {
  it.each(["glob", "grep"])("refuses unsupported POSIX named classes instead of silently bypassing ignore rules in %s", async (name) => {
    const h = harness();
    write(h.workspace, ".gitignore", "[[:digit:]].txt\n");
    write(h.workspace, "7.txt", "NEEDLE");
    const outcome = await h.run(name, { pattern: name === "glob" ? "**/*" : "NEEDLE" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("unsupported POSIX named character classes");
    expect(outcome.output).toContain("results incomplete");
    expect(outcome.output).not.toContain("7.txt");
    expect(outcome.output).not.toContain("NEEDLE");
  });

  it("times out a catastrophic ignore rule during glob while the main event loop stays responsive", async () => {
    const h = harness();
    write(h.workspace, ".gitignore", `${"*a".repeat(20)}*b\n`);
    write(h.workspace, `${"a".repeat(200)}.txt`, "NEEDLE");
    const outcome = await isolatedSearch(h.workspace, { pattern: "**/*", timeoutMs: 150 }, undefined, "glob");
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.output).toContain("search exceeded 150 ms; results incomplete");
    expect(outcome.result.timedOut).toBe(true);
    expect(outcome.elapsed).toBeLessThan(1_500);
    expect(outcome.ticks).toBeGreaterThan(2);
  });

  it.each(["glob", "grep"])("refuses oversized ignore files instead of leaking excluded files through %s", async (name) => {
    const h = harness();
    write(h.workspace, ".gitignore", `${"# comment\n".repeat(8_000)}hidden.txt\n`);
    write(h.workspace, "hidden.txt", "NEEDLE");
    const outcome = await h.run(name, { pattern: name === "glob" ? "**/*" : "NEEDLE" });
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain("ignore file .gitignore exceeded 64000 bytes or changed during reading; results incomplete");
    expect(outcome.output).not.toContain("hidden.txt");
    expect(outcome.output).not.toContain("NEEDLE");
  });

  it("honours ignore character classes, escapes and significant spaces without changing glob syntax", async () => {
    const h = harness();
    write(h.workspace, ".gitignore", [
      "# a comment", "letter[0-9].txt", "negated[!a-c].txt", "\\#literal.txt", "\\!literal.txt",
      "space\\ name.txt", "trailing.txt   ", "trailing-space\\ ", " leading.txt", "cache/**/generated[0-9].js", "priority.txt"
    ].join("\n"));
    write(h.workspace, ".ignore", "!priority.txt\n");
    const excluded = ["letter7.txt", "negatedz.txt", "#literal.txt", "!literal.txt", "space name.txt", "trailing.txt", "trailing-space ", " leading.txt", "cache/generated1.js", "cache/deep/generated2.js"];
    const included = ["letterx.txt", "negatedb.txt", "ordinary.txt", "trailing-space", "priority.txt", "literal[ab].txt", "literala.txt"];
    for (const path of [...excluded, ...included]) write(h.workspace, path, "NEEDLE");
    for (const name of ["glob", "grep"]) {
      const outcome = await h.run(name, { pattern: name === "glob" ? "**/*" : "NEEDLE" });
      const paths = outcome.output.split("\n").map(line => name === "grep" ? line.split(":1:")[0] : line);
      for (const path of excluded) expect(paths).not.toContain(path);
      for (const path of included) expect(paths).toContain(path);
    }
    const literalGlob = await h.run("glob", { pattern: "literal[ab].txt" });
    expect(literalGlob.output).toBe("literal[ab].txt");
  });

  it("applies root and nested rules, negation and explicit includeIgnored to both searches", async () => {
    const h = harness();
    write(h.workspace, ".gitignore", "build/\n*.log\n!keep.log\n/root-only.txt\n");
    write(h.workspace, "src/.gitignore", "local.txt\n");
    write(h.workspace, ".ignore", "custom.txt\n");
    for (const path of ["build/out.js", "src/drop.log", "keep.log", "root-only.txt", "src/root-only.txt", "src/local.txt", "src/real.js", "custom.txt"]) {
      write(h.workspace, path, "NEEDLE");
    }
    for (const name of ["glob", "grep"]) {
      const args = name === "glob" ? { pattern: "**/*" } : { pattern: "NEEDLE" };
      const outcome = await h.run(name, args);
      expect(outcome.output).toContain("keep.log");
      expect(outcome.output).toContain("src/root-only.txt");
      expect(outcome.output).toContain("src/real.js");
      expect(outcome.output).not.toContain("build/out.js");
      expect(outcome.output).not.toContain("src/drop.log");
      expect(outcome.output).not.toContain("src/local.txt");
      expect(outcome.output).not.toContain("custom.txt");
      expect(outcome.output.split("\n").some(line => line.startsWith("root-only.txt"))).toBe(false);
      const explicit = await h.run(name, { ...args, includeIgnored: true });
      expect(explicit.output).toContain("build/out.js");
      expect(explicit.output).toContain("src/local.txt");
      expect(explicit.output).toContain("custom.txt");
    }
  });
});

describe("safe search file opens", () => {
  it("bounds a read before allocating and does not call a capped prefix a complete file", async () => {
    const h = harness();
    write(h.workspace, "wide.txt", "0123456789");
    const { readWorkspaceFile } = await import(new URL("../dist/tools/builtin/workspaceWalk.js", import.meta.url).href) as typeof import("../src/tools/builtin/workspaceWalk.js");
    const prefix = readWorkspaceFile(h.workspace, "wide.txt", 4, 20);
    expect(prefix?.bytes.toString()).toBe("0123");
    expect(prefix?.complete).toBe(false);
    const oversized = readWorkspaceFile(h.workspace, "wide.txt", 100, 4);
    expect(oversized?.bytes.length).toBe(0);
    expect(oversized?.complete).toBe(false);
  });

  it("does not call a file complete if it grew during the read", async () => {
    const h = harness();
    write(h.workspace, "growing.txt", "NEEDLE");
    const modulePath = fileURLToPath(new URL("../dist/tools/builtin/workspaceWalk.js", import.meta.url));
    const source = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { pathToFileURL } from "node:url";
      const { readWorkspaceFile } = await import(pathToFileURL(${JSON.stringify(modulePath)}).href);
      const original = fs.readSync;
      let grew = false;
      fs.readSync = (...args) => {
        const count = original(...args);
        if (!grew) { grew = true; fs.appendFileSync(${JSON.stringify(join(h.workspace, "growing.txt"))}, "-GROWN"); }
        return count;
      };
      syncBuiltinESMExports();
      const result = readWorkspaceFile(${JSON.stringify(h.workspace)}, "growing.txt", 100);
      console.log(JSON.stringify({ complete: result?.complete, grew }));
    `;
    const child = await execFileAsync(process.execPath, ["--input-type=module", "--eval", source], { timeout: 3_000 });
    expect(JSON.parse(child.stdout)).toEqual({ complete: false, grew: true });
  });

  it.each(["fifo", "symlink", "parent-symlink", "file-replaced"])("refuses a %s substituted immediately before open", async (replacement) => {
    const h = harness();
    const outside = mkdtempSync(join(tmpdir(), "amc-search-outside-"));
    dirs.push(outside);
    write(outside, "target.txt", "OUTSIDE-SECRET");
    write(h.workspace, "folder/target.txt", "INSIDE");
    const modulePath = fileURLToPath(new URL("../dist/tools/builtin/workspaceWalk.js", import.meta.url));
    const source = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { execFileSync } from "node:child_process";
      import { pathToFileURL } from "node:url";
      import { join } from "node:path";
      const { readWorkspaceFile } = await import(pathToFileURL(${JSON.stringify(modulePath)}).href);
      const workspace = fs.realpathSync(${JSON.stringify(h.workspace)});
      const outside = ${JSON.stringify(outside)};
      const target = join(workspace, "folder/target.txt");
      const original = fs.openSync;
      let swapped = false;
      fs.openSync = (path, ...args) => {
        if (String(path) === target && !swapped) {
          swapped = true;
          if (${JSON.stringify(replacement)} === "file-replaced") {
            const descriptor = original(path, ...args);
            fs.renameSync(target, join(workspace, "original.txt"));
            fs.writeFileSync(target, "REPLACEMENT");
            return descriptor;
          }
          if (${JSON.stringify(replacement)} === "parent-symlink") {
            fs.renameSync(join(workspace, "folder"), join(workspace, "held"));
            fs.symlinkSync(outside, join(workspace, "folder"));
          } else {
            fs.unlinkSync(target);
            if (${JSON.stringify(replacement)} === "fifo") execFileSync("mkfifo", [target]);
            else fs.symlinkSync(join(outside, "target.txt"), target);
          }
        }
        return original(path, ...args);
      };
      syncBuiltinESMExports();
      const result = readWorkspaceFile(workspace, "folder/target.txt", 100);
      console.log(JSON.stringify({ refused: result === null, swapped }));
    `;
    const child = await execFileAsync(process.execPath, ["--input-type=module", "--eval", source], { timeout: 3_000 });
    expect(JSON.parse(child.stdout)).toEqual({ refused: true, swapped: true });
  });
});


describe("scoped search roots", () => {
  it("refuses unvalidated worker roots before walking outside or following a replaced link", async () => {
    const h = harness();
    const outside = mkdtempSync(join(tmpdir(), "amc-search-walk-outside-"));
    dirs.push(outside);
    write(outside, "private.ts", "NEEDLE");
    symlinkSync(outside, join(h.workspace, "escape"));
    write(h.workspace, "file.ts", "NEEDLE");
    const { walkWorkspace } = await import(new URL("../dist/tools/builtin/workspaceWalk.js", import.meta.url).href) as typeof import("../src/tools/builtin/workspaceWalk.js");
    for (const path of ["../", outside, "escape", "file.ts"]) {
      expect(() => walkWorkspace(h.workspace, { path, maxFiles: 10, maxFileBytes: 100 }), path).toThrow();
    }
  });

  it.each(["glob", "grep"])("roots %s in the requested directory and keeps workspace-relative paths", async (name) => {
    const h = harness();
    write(h.workspace, "src/deep/inside.ts", "NEEDLE");
    write(h.workspace, "outside.ts", "NEEDLE");
    const outcome = await h.run(name, { pattern: name === "glob" ? "**/*.ts" : "needle", path: "src", caseInsensitive: true });
    expect(outcome.ok).toBe(true);
    expect(outcome.output).toContain("src/deep/inside.ts");
    expect(outcome.output).not.toContain("outside.ts");
  });

  it.each(["glob", "grep"])("keeps ancestor ignore rules when scoping %s", async (name) => {
    const h = harness();
    write(h.workspace, ".gitignore", "src/drop.ts\nignored/\n");
    write(h.workspace, "src/.ignore", "local.ts\n");
    for (const path of ["src/drop.ts", "src/local.ts", "src/keep.ts", "ignored/file.ts"]) write(h.workspace, path, "NEEDLE");
    const args = { pattern: name === "glob" ? "**/*.ts" : "NEEDLE", path: "src" };
    const outcome = await h.run(name, args);
    expect(outcome.ok).toBe(true);
    expect(outcome.output).toContain("src/keep.ts");
    expect(outcome.output).not.toContain("src/drop.ts");
    expect(outcome.output).not.toContain("src/local.ts");
    const explicit = await h.run(name, { ...args, includeIgnored: true });
    expect(explicit.output).toContain("src/drop.ts");
    expect(explicit.output).toContain("src/local.ts");
    expect((await h.run(name, { ...args, path: "ignored" })).output).not.toContain("ignored/file.ts");
    expect((await h.run(name, { ...args, path: "ignored", includeIgnored: true })).output).toContain("ignored/file.ts");
  });

  it.each(["glob", "grep"])("refuses lexical, symlink, protected and non-directory roots in %s", async (name) => {
    const h = harness();
    const outside = mkdtempSync(join(tmpdir(), "amc-search-outside-"));
    dirs.push(outside);
    write(outside, "private.ts", "NEEDLE");
    symlinkSync(outside, join(h.workspace, "escape"));
    write(h.workspace, "file.ts", "NEEDLE");
    for (const directory of [".amc", ".git"]) mkdirSync(join(h.workspace, directory));
    for (const path of ["../", outside, "escape", ".amc", ".git", "file.ts", "missing"]) {
      const outcome = await h.run(name, { pattern: name === "glob" ? "**/*.ts" : "NEEDLE", path });
      expect(outcome.ok, path).toBe(false);
      expect(outcome.output, path).not.toContain("private.ts");
    }
  });
});

/** SH-TOOLS-04: ripgrep's everyday options over the JavaScript engine, through the real worker; every cap still speaks. */
describe("grep options", () => {
  it("matches a pattern literally with fixedStrings", async () => {
    const h = harness();
    write(h.workspace, "f.txt", "a.b\naXb\n");
    const literal = await h.run("grep", { pattern: "a.b", fixedStrings: true });
    expect(literal.output).toBe("f.txt:1:a.b");
    expect((await h.run("grep", { pattern: "a.b" })).output.split("\n")).toEqual(["f.txt:1:a.b", "f.txt:2:aXb"]);
    // A literal that is not a valid regex still searches, as text.
    expect((await h.run("grep", { pattern: "(unbalanced", fixedStrings: true })).output).toBe("[amc: no matches for (unbalanced]");
  });

  it("prints context lines as path-line-text with -- between groups, never a line twice", async () => {
    const h = harness();
    write(h.workspace, "c.txt", ["l1", "l2", "HIT", "l4", "l5", "l6", "l7", "HIT", "HIT", "l10"].join("\n"));
    const outcome = await h.run("grep", { pattern: "HIT", context: 1 });
    expect(outcome.output.split("\n")).toEqual([
      "c.txt-2-l2", "c.txt:3:HIT", "c.txt-4-l4", "--", "c.txt-7-l7", "c.txt:8:HIT", "c.txt:9:HIT", "c.txt-10-l10"
    ]);
  });

  it("counts context lines against the byte cap", async () => {
    const h = harness();
    write(h.workspace, "wide.txt", `${"x".repeat(300)}\nHIT\n${"y".repeat(300)}\n`.repeat(10));
    const outcome = await h.run("grep", { pattern: "HIT", context: 1, maxBytes: 1_500 });
    expect(outcome.output).toContain("stopped at 1500 bytes");
    expect(Buffer.byteLength(outcome.output, "utf8")).toBeLessThan(1_700);
  });

  it("lists unique paths in files mode and path:count with a total in count mode", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "HIT\nHIT\nHIT\n");
    write(h.workspace, "b.txt", "x\nHIT\n");
    write(h.workspace, "c.txt", "none\n");
    expect((await h.run("grep", { pattern: "HIT", mode: "files" })).output.split("\n")).toEqual(["a.txt", "b.txt"]);
    expect((await h.run("grep", { pattern: "HIT", mode: "count" })).output.split("\n")).toEqual(["a.txt:3", "b.txt:1", "[amc: 4 matches in 2 files]"]);
    expect((await h.run("grep", { pattern: "HIT", mode: "files", maxResults: 1 })).output).toContain("stopped at 1 files; more exist — pass offset 1");
  });

  it("pages count mode by files, totals only the page shown, and says when a page is past the end", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "HIT\nHIT\n");
    write(h.workspace, "b.txt", "HIT\nHIT\nHIT\n");
    write(h.workspace, "c.txt", "HIT\n");
    const page = async (offset: number) => (await h.run("grep", { pattern: "HIT", mode: "count", maxResults: 1, offset })).output.split("\n");
    const first = await page(0);
    expect(first[0]).toBe("a.txt:2");
    expect(first[1]).toContain("pass offset 1");
    expect(first[2]).toBe("[amc: 2 matches in 1 files on this page]");
    const second = await page(1);
    expect(second[0]).toBe("b.txt:3");
    expect(second[1]).toContain("pass offset 2");
    // A later page totals only itself, and says so: the workspace holds 6 matches in 3 files.
    expect(await page(2)).toEqual(["c.txt:1", "[amc: 1 matches in 1 files on this page]"]);
    expect(await page(3)).toEqual(["[amc: no entries at offset 3; 3 files in total]"]);
    expect((await h.run("grep", { pattern: "HIT", mode: "count" })).output.split("\n").at(-1)).toBe("[amc: 6 matches in 3 files]");
  });

  it("never counts or pages past what the output byte cap let through", async () => {
    const h = harness();
    write(h.workspace, "a.txt", "HIT\nHIT\nHIT\n");
    write(h.workspace, "b.txt", "HIT\nHIT\n");
    // Count mode: b.txt's row does not fit, so it is neither counted nor totalled.
    const counted = (await h.run("grep", { pattern: "HIT", mode: "count", maxBytes: 10 })).output.split("\n");
    expect(counted).toEqual(["a.txt:3", "[amc: stopped at 10 bytes of output; more matches exist]", "[amc: 3 matches in 1 files on this page]"]);
    // Content mode with both caps in one file: a.txt fills the two-match page, but only its first row fits the bytes.
    // "pass offset 2" would skip the match never printed, so no offset is named.
    const content = (await h.run("grep", { pattern: "HIT", maxResults: 2, maxBytes: 12 })).output.split("\n");
    expect(content).toEqual(["a.txt:1:HIT", "[amc: stopped at 12 bytes of output; more matches exist]"]);
  });

  it("pages with offset and names the next page, and says when a page is past the end", async () => {
    const h = harness();
    write(h.workspace, "many.txt", Array.from({ length: 12 }, (_, index) => `hit ${index + 1}`).join("\n"));
    const first = await h.run("grep", { pattern: "hit", maxResults: 5 });
    expect(first.output).toContain("many.txt:5:hit 5");
    expect(first.output).toContain("pass offset 5 for the next page");
    const second = await h.run("grep", { pattern: "hit", maxResults: 5, offset: 5 });
    expect(second.output.split("\n").slice(0, 5)).toEqual([6, 7, 8, 9, 10].map((line) => `many.txt:${line}:hit ${line}`));
    expect(second.output).toContain("after offset 5; more exist — pass offset 10");
    const last = await h.run("grep", { pattern: "hit", maxResults: 5, offset: 10 });
    expect(last.output.split("\n")).toEqual(["many.txt:11:hit 11", "many.txt:12:hit 12"]);
    expect((await h.run("grep", { pattern: "hit", offset: 40 })).output).toBe("[amc: no entries at offset 40; 12 matches in total]");
  });

  it("tests a multiline pattern against the whole file and reports each match at its first line", async () => {
    const h = harness();
    write(h.workspace, "m.txt", "intro\nfoo\nbar\nmid\nfoo\nbaz\n");
    expect((await h.run("grep", { pattern: "foo\\nbar" })).output).toContain("no matches");
    const outcome = await h.run("grep", { pattern: "foo\\nbar", multiline: true });
    expect(outcome.output).toBe("m.txt:2:foo");
    expect((await h.run("grep", { pattern: "foo.*?baz", multiline: true, mode: "count" })).output).toContain("m.txt:1");
  });
});

describe("glob sortBy", () => {
  it("lists newest first with mtime and keeps the walk order by default", async () => {
    const h = harness();
    write(h.workspace, "a.ts", "a");
    write(h.workspace, "b.ts", "b");
    write(h.workspace, "c.ts", "c");
    const at = (seconds: number) => new Date(2026, 0, 1, 0, 0, seconds);
    utimesSync(join(h.workspace, "a.ts"), at(20), at(20));
    utimesSync(join(h.workspace, "b.ts"), at(30), at(30));
    utimesSync(join(h.workspace, "c.ts"), at(10), at(10));
    expect((await h.run("glob", { pattern: "*.ts" })).output.split("\n")).toEqual(["a.ts", "b.ts", "c.ts"]);
    const [first, second, third, remark] = (await h.run("glob", { pattern: "*.ts", sortBy: "mtime" })).output.split("\n");
    expect([first, second, third]).toEqual(["b.ts  2026-01-01 00:00", "a.ts  2026-01-01 00:00", "c.ts  2026-01-01 00:00"]);
    expect(remark).toMatch(/^\[amc: .* it is \d{4}-\d\d-\d\d \d\d:\d\d there now\]$/);
  });
});

import { scanGlob } from "../src/tools/builtin/grepWorker.js";
import { WORKSPACE_IO } from "../src/tools/builtin/workspaceWalk.js";

it("a held glob returns bare names and a vanished file sorts last with unknown time", () => {
  const { workspace } = harness();
  write(workspace, "a.ts", "a");
  write(workspace, "b.ts", "b");
  const input = { kind: "glob", workspace, args: { pattern: "*.ts", sortBy: "mtime", timeoutMs: 1000, maxResults: 10, includeIgnored: false } } as const;
  const io = { ...WORKSPACE_IO, modified: () => new Map([["b.ts", 1000], ["a.ts", -1]]) };
  expect(scanGlob(input, io).output).toBe("b.ts\na.ts");
  expect(scanGlob({ ...input, args: { ...input.args, times: true } }, io).output.split("\n")[1]).toBe("a.ts  unknown");
});

import { realpathSync, statSync } from "node:fs";
import { scanGrep, type GrepArgs } from "../src/tools/builtin/grepScan.js";

it("a held search shows names without dates when the request leaves times out", async () => {
  const workspace = realpathSync(harness().workspace);
  write(workspace, "note.ts", "notes");
  const { dev, ino } = statSync(workspace, { bigint: true });
  const job = { workspace, kind: "glob", root: { path: workspace, dev: String(dev), ino: String(ino) },
    args: { pattern: "*.ts", sortBy: "mtime", timeoutMs: 1000, maxResults: 10, includeIgnored: false } };
  // Held searches enter the pinned folder, so run this one in its own process as the tool does.
  const moduleUrl = new URL("../dist/tools/builtin/heldSearch.js", import.meta.url).href;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e",
    "const { scanHeld } = await import(process.argv[1]); process.stdout.write(JSON.stringify(await scanHeld(JSON.parse(process.argv[2]))));",
    moduleUrl, JSON.stringify(job)], { cwd: workspace });
  expect(JSON.parse(stdout)).toEqual({ ok: true, output: "note.ts" });
});

describe("a search in a copy counts only files the chat can read", () => {
  function search() {
    const { workspace } = harness();
    write(workspace, "a.txt", "before\nItem.\nafter\nspace\nmore\nItem.\nend");
    write(workspace, "b.txt", "item.\n");
    write(workspace, "private.txt", "Item. confidential");
    write(workspace, ".env", "Item. key");
    write(workspace, "note.md", "other");
    const base: GrepArgs = { pattern: "item.", under: ".agents/copies/market", caseInsensitive: true, includeIgnored: true, fixedStrings: true,
      context: 1, mode: "content", multiline: false, offset: 0, timeoutMs: 1000, maxBytes: 1000, maxResults: 10, maxScannedBytes: 5000,
      rules: [{ allow: [], deny: [".agents/copies/market/private.txt"] }] };
    return (more: Partial<GrepArgs> = {}) => scanGrep(workspace, { ...base, ...more });
  }
  it("shows context in groups and keeps the folder's closed paths out of the results", () => {
    const found = search()().output;
    expect(found).toContain("a.txt-1-before\na.txt:2:Item.\na.txt-3-after\n--\na.txt-5-more\na.txt:6:Item.");
    expect(found).toContain("2 files were not searched");
    expect(found).not.toMatch(/key\b|confidential/);
  });
  it("counts by file and resumes on the next file", () => {
    const scan = search(), first = scan({ mode: "count", maxResults: 1 }).output;
    expect(first).toContain("a.txt:2");
    expect(first).toContain("pass offset 1");
    expect(scan({ mode: "count", offset: 1 }).output).toContain("b.txt:1");
    expect(scan({ mode: "files", offset: 1 }).output.split("\n")[0]).toBe("b.txt");
    expect(scan({ offset: 5 }).output).toContain("3 matches in total");
  });
  it("distinguishes an output limit, incomplete scan and a search with no hits", () => {
    const scan = search();
    expect(scan({ maxBytes: 2 }).output).toContain("2 bytes of output");
    expect(scan({ maxScannedBytes: 4 }).output).toContain("4 bytes scanned");
    expect(scan({ include: "*.md" }).output).toContain("no matches");
  });
  it("finds a pattern across lines and explains an invalid pattern", () => {
    const scan = search();
    expect(scan({ fixedStrings: false, multiline: true, pattern: "before.*after" }).output).toContain("a.txt:1:before");
    expect(scan({ fixedStrings: false, pattern: "[" })).toMatchObject({ ok: false, output: expect.stringContaining("invalid search pattern") });
  });
});
