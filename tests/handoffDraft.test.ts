/**
 * HL-22: `amc session note-draft <id>` drafts in a fork and never writes the parent. Stub provider only.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
import { handoffDraftPrompt, writeHandoffDraft } from "../src/session/handoffDraft.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { initWorkspace } from "../src/workspace.js";

const CLI = resolve("dist/cli.js");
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
const fake = (reply: string) => () => ({ forkSessionId: "fork-1", reply });
const draft = (args: string[]) => spawnSync(process.execPath, [CLI, "session", "note-draft", ...args, "--credentials-home", home],
  { cwd: dir, encoding: "utf8", env: { ...process.env } });

describe("the draft file (HL-22)", () => {
  it("asks for the six summary sections", () => {
    for (const section of SUMMARY_SECTIONS) expect(handoffDraftPrompt()).toContain(section);
  });

  it("is redacted, 0600, exclusive-create unless --force, never through a link; a bad id is refused", () => {
    optIn.on = true;
    const secret = "sk-ant-api03-" + "Q".repeat(40);
    const written = writeHandoffDraft(dir, "abc-123", {}, fake(`State: done. Key used: ${secret}\n`));
    expect(written.path).toBe(join(dir, ".amc", "handoff", "abc-123.md"));
    expect(readFileSync(written.path, "utf8")).not.toContain(secret);
    expect(statSync(written.path).mode & 0o777).toBe(0o600);
    expect(() => writeHandoffDraft(dir, "abc-123", {}, fake("again"))).toThrow("exists; pass --force to replace it");
    writeHandoffDraft(dir, "abc-123", { force: true }, fake("replaced"));
    expect(readFileSync(written.path, "utf8")).toBe("replaced\n");
    const target = join(dir, "target.md"); writeFileSync(target, "keep");
    symlinkSync(target, join(dir, "link.md"));
    expect(() => writeHandoffDraft(dir, "abc-123", { out: "link.md", force: true }, fake("x"))).toThrow("is a symbolic link");
    expect(readFileSync(target, "utf8")).toBe("keep");
    expect(() => writeHandoffDraft(dir, "../../etc", {}, fake("x"))).toThrow("That is not a session id");
  });
});

describe("amc session note-draft through the CLI (HL-22)", () => {
  it("drafts in a fork: the parent gets no row and resumes and forks afterwards as before", async () => {
    const parent = (await run(["start the work", "--keep-open"])).json!.sessionId as string;
    const before = readNativeSessionEvents(dir, parent).length;
    const r = draft([parent]);
    expect(r.status, r.stderr).toBe(0);
    const path = join(dir, ".amc", "handoff", `${parent}.md`);
    expect(readFileSync(path, "utf8").length).toBeGreaterThan(0);
    expect(r.stdout).toContain(`amc agent-loop chat --continue-from ${parent} --note`);
    expect(readNativeSessionEvents(dir, parent).length, "the parent gets no row").toBe(before);
    expect(readNativeSessionEvents(dir, parent).some(row => row.event_type === "loop/compact")).toBe(false);
    const resumed = await run(["next", "--session", parent]);
    expect(resumed.failures, resumed.errors).toEqual([]);
    const forked = await run(["fork it", "--fork-from", parent]);
    expect(forked.failures, forked.errors).toEqual([]);
  }, 180_000);

  it("passes the fork's refusal through in words and writes nothing", () => {
    const r = draft(["00000000-0000-4000-8000-000000000000"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("did not complete");
    expect(r.stderr).toContain("Write the note yourself");
    expect(existsSync(join(dir, ".amc", "handoff"))).toBe(false);
  }, 60_000);
});
