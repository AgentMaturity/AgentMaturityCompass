/**
 * HL-22: `amc session note-draft <id>` drafts in a fork and never writes the parent. Stub provider only.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const optIn = vi.hoisted(() => ({ on: false }));
vi.mock("../src/dataflow/processorRegistry.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/dataflow/processorRegistry.js")>();
  return { ...real, protectedDataOptedIn: (workspace: string) => optIn.on || real.protectedDataOptedIn(workspace) };
});

import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { SUMMARY_SECTIONS } from "../src/agent/compaction/summaryPrompt.js";
import { handoffDraftPrompt, handoffDraftRun, writeHandoffDraft } from "../src/session/handoffDraft.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

const CLI = resolve("dist/cli.js");
const identity = { agentId: "default", harnessVersion: "draft-fixture", compositionDigest: sha256Hex("draft-composition"), policyDigest: sha256Hex("draft-policy") };
let dir = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  optIn.on = false;
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "handoff-draft-passphrase");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-draft-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-draft-home-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  for (const root of [dir, home]) rmSync(root, { recursive: true, force: true });
});

async function run(argv: string[]) {
  const out: string[] = [], errors: string[] = [], failures: number[] = [];
  const io: AgentLoopCliIo = { log: line => out.push(String(line)), error: line => errors.push(String(line)), fail: () => failures.push(1), exit: () => undefined };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  process.chdir(dir);
  try { await program.parseAsync(["agent-loop", "run", "--provider", "stub", "--credentials-home", home, "--json", ...argv], { from: "user" }); }
  finally { process.chdir(cwd); }
  return { errors: errors.join("\n"), failures, json: JSON.parse(out.at(-1) ?? "null") as Record<string, any> | null };
}

/** A closed session whose last turn has the given text blocks (an earlier turn says "earlier answer"). */
function forkLike(blocks: readonly string[]): string {
  const service = new SessionService(dir);
  service.open(identity);
  service.startTurn({ trigger: "user" }); service.recordUserMessage("first"); service.startStep();
  service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "earlier answer", stopReason: "end_turn" });
  service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
  service.startTurn({ trigger: "user" }); service.recordUserMessage("draft"); service.startStep();
  blocks.forEach((content, blockIndex) => service.recordAssistantBlock({ blockIndex, blockKind: "text", content, stopReason: blockIndex === blocks.length - 1 ? "end_turn" : null }));
  service.endStep({ stopReason: "end_turn", usage: null }); service.endTurn({ reason: "complete" }); service.sealTurn();
  const id = service.sessionId;
  service.close({ reason: "completed" });
  return id;
}
const fakeRun = (forkId: string, calls: string[][] = []) => (args: readonly string[]) => { calls.push([...args]); return { status: 0, stdout: JSON.stringify({ sessionId: forkId }, null, 2), stderr: "" }; };
const route = { provider: "stub" };
const draft = (args: string[]) => spawnSync(process.execPath, [CLI, "session", "note-draft", ...args, "--credentials-home", home],
  { cwd: dir, encoding: "utf8", env: { ...process.env } });

describe("the draft file (HL-22)", () => {
  it("asks for the six summary sections", () => {
    for (const section of SUMMARY_SECTIONS) expect(handoffDraftPrompt()).toContain(section);
  });

  it("keeps every assistant text block of the draft turn, in order, and nothing from earlier turns; says the route first", () => {
    const fork = forkLike(["## Goal\nFinish the parser.", "## Next step\nWrite the empty-input test."]);
    const lines: string[] = [], calls: string[][] = [];
    const written = writeHandoffDraft(dir, "abc-123", { route: { provider: "stub", model: "m1" }, log: (line) => { lines.push(line); expect(calls).toEqual([]); } }, fakeRun(fork, calls));
    expect(readFileSync(written.path, "utf8")).toBe("## Goal\nFinish the parser.\n\n## Next step\nWrite the empty-input test.\n");
    expect(lines).toEqual(["A model turn will run on route stub/m1 in a new fork session of abc-123; the fork session is kept."]);
    expect(calls[0]).toContain("--fork-from");
    expect(calls[0]).not.toContain("--fork-words");
  });

  it("copies only the words when asked, and gives what has to stay to the AI and not to the command line", () => {
    const { args, input } = handoffDraftRun("abc-123", route, { words: true, keep: "the numbers" });
    expect(args).toEqual(expect.arrayContaining(["--fork-from", "abc-123", "--fork-words"]));
    expect(args.join(" ")).not.toContain("numbers");
    expect(input).toContain("the person wants this to stay in the note: the numbers");
  });

  it("is redacted and 0600; --force writes a new file renamed over the old one, 0600 even over a 0644 file", () => {
    optIn.on = true;
    const secret = "sk-ant-api03-" + "Q".repeat(40);
    const written = writeHandoffDraft(dir, "abc-123", { route, log: () => undefined }, fakeRun(forkLike([`State: done. Key used: ${secret}`])));
    expect(written.path).toBe(join(dir, ".amc", "handoff", "abc-123.md"));
    expect(readFileSync(written.path, "utf8")).not.toContain(secret);
    expect(statSync(written.path).mode & 0o777).toBe(0o600);
    chmodSync(written.path, 0o644);
    const inode = statSync(written.path).ino;
    writeHandoffDraft(dir, "abc-123", { force: true, route, log: () => undefined }, fakeRun(forkLike(["replaced"])));
    expect(readFileSync(written.path, "utf8")).toBe("replaced\n");
    expect(statSync(written.path).mode & 0o777).toBe(0o600);
    expect(statSync(written.path).ino).not.toBe(inode);
  });

  it("checks --out before the turn: exists, symlink, hard link, symlinked folder, outside the workspace, directory; no route; bad id", () => {
    const calls: string[][] = [];
    const go = (out: string | undefined, force = false) => () => writeHandoffDraft(dir, "abc-123", { ...(out === undefined ? {} : { out }), force, route, log: () => undefined }, fakeRun("unused", calls));
    writeFileSync(join(dir, "exists.md"), "keep");
    const target = join(dir, "target.md"); writeFileSync(target, "keep"); symlinkSync(target, join(dir, "link.md"));
    linkSync(target, join(dir, "hard.md"));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-draft-outside-")));
    mkdirSync(join(dir, "folder.md"));
    expect(go("exists.md")).toThrow("exists; pass --force to replace it");
    expect(go("link.md", true)).toThrow("is a symbolic link");
    expect(go("hard.md", true)).toThrow("has more than one name");
    expect(go(join(outside, "x.md"))).toThrow("is outside this workspace");
    expect(go("../x.md")).toThrow("is outside this workspace");
    expect(go("folder.md", true)).toThrow("is a directory");
    symlinkSync(outside, join(dir, ".amc", "handoff"));
    expect(go(undefined)).toThrow(".amc/handoff is a symbolic link");
    expect(() => writeHandoffDraft(dir, "abc-123", { route: {}, log: () => undefined }, fakeRun("unused", calls))).toThrow("name its route with --provider <id> and --model <model>");
    expect(() => writeHandoffDraft(dir, "../../etc", { route, log: () => undefined }, fakeRun("unused", calls))).toThrow("That is not a session id");
    expect(calls, "no turn ran").toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("keep");
    rmSync(outside, { recursive: true, force: true });
  });
});

describe("amc session note-draft through the CLI (HL-22)", () => {
  it("drafts in a fork: the parent gets no row and resumes and forks afterwards as before; the next command quotes its path", async () => {
    const parent = (await run(["start the work", "--keep-open"])).json!.sessionId as string;
    const before = readNativeSessionEvents(dir, parent).length;
    const r = draft([parent, "--provider", "stub", "--out", "my 'notes'.md"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("A model turn will run on route stub/(its default model)");
    expect(readFileSync(join(dir, "my 'notes'.md"), "utf8").length).toBeGreaterThan(0);
    expect(r.stdout).toContain(`amc agent-loop run --continue-from ${parent} --note '${dir}/my '\\''notes'\\''.md'`);
    expect(readNativeSessionEvents(dir, parent).length, "the parent gets no row").toBe(before);
    expect(readNativeSessionEvents(dir, parent).some(row => row.event_type === "loop/compact")).toBe(false);
    const resumed = await run(["next", "--session", parent]);
    expect(resumed.failures, resumed.errors).toEqual([]);
    const forked = await run(["fork it", "--fork-from", parent]);
    expect(forked.failures, forked.errors).toEqual([]);
  }, 180_000);

  it("without a route it is refused and runs nothing; a refused fork is passed through and nothing is written", () => {
    const none = draft(["00000000-0000-4000-8000-000000000000"]);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("--provider <id> and --model <model>");
    const r = draft(["00000000-0000-4000-8000-000000000000", "--provider", "stub"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("did not complete");
    expect(r.stderr).toContain("Write the note yourself");
    expect(existsSync(join(dir, ".amc", "handoff"))).toBe(false);
  }, 60_000);
});
