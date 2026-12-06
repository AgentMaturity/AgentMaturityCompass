/**
 * `amc session note-draft <id>` driven in-process (coverage of the command file; the CLI-spawning cases live in
 * handoffDraft.test.ts). The refusal cases run the real writeHandoffDraft on the stub route; the success case
 * replaces it, because the real one spawns process.argv[1] (the test runner here) for the fork's turn.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ result: null as null | { path: string; forkSessionId: string }, calls: [] as unknown[][] }));
vi.mock("../src/session/handoffDraft.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/session/handoffDraft.js")>();
  return {
    ...real,
    writeHandoffDraft: (...args: Parameters<typeof real.writeHandoffDraft>) => {
      if (fake.result === null) return real.writeHandoffDraft(...args);
      fake.calls.push(args);
      args[2].log("route line \u001b[31mred\u001b[0m");
      return fake.result;
    }
  };
});

import { registerSessionNoteDraftCommand } from "../src/cli-session-note-draft-command.js";

let dir = "";
const cwd = process.cwd();
let exitCode: typeof process.exitCode;
beforeEach(() => {
  fake.result = null; fake.calls = [];
  exitCode = process.exitCode; process.exitCode = undefined;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-note-draft-cmd-")));
});
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  process.exitCode = exitCode;
  rmSync(dir, { recursive: true, force: true });
});

async function run(args: string[]) {
  const out: string[] = [], errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...parts) => { out.push(parts.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...parts) => { errors.push(parts.join(" ")); });
  const program = new Command().name("amc").exitOverride();
  registerSessionNoteDraftCommand(program.command("session"));
  process.chdir(dir);
  try { await program.parseAsync(["node", "amc", "session", "note-draft", ...args]); }
  finally { process.chdir(cwd); }
  return { out, errors, exitCode: process.exitCode };
}

describe("session note-draft command (in-process)", () => {
  it("refuses a value that is not a session id, exit 1, nothing on stdout", async () => {
    const result = await run(["not a session id", "--provider", "stub"]);
    expect(result.errors.join("\n")).toMatch(/not a session id/);
    expect(result.out).toEqual([]);
    expect(result.exitCode).toBe(1);
  });

  it("refuses a run without --provider and names the route options", async () => {
    const result = await run(["abc-123"]);
    expect(result.errors.join("\n")).toMatch(/--provider <id>/);
    expect(result.exitCode).toBe(1);
  });

  it("reports the draft path and the next command, quoting the path for the shell and escaping controls", async () => {
    fake.result = { path: join(dir, "it's here.md"), forkSessionId: "fork-1" };
    const result = await run(["abc-123", "--provider", "stub", "--model", "m1", "--out", "x.md", "--force",
      "--base-url", "http://127.0.0.1:4400", "--credential", "ref", "--credentials-home", dir]);
    expect(result.exitCode).toBeUndefined();
    expect(result.errors).toEqual([]);
    const [, id, options] = fake.calls[0] as [string, string, Record<string, unknown>];
    expect(id).toBe("abc-123");
    expect(options).toMatchObject({ out: "x.md", force: true,
      route: { provider: "stub", model: "m1", baseUrl: "http://127.0.0.1:4400", credential: "ref", credentialsHome: dir } });
    expect(result.out[0]).toContain("route line");
    expect(result.out[0]).not.toContain("\u001b");
    expect(result.out[1]).toBe(`Draft written to ${join(dir, "it's here.md")} by a turn in session fork-1, a fork of abc-123; abc-123 was not changed.`);
    expect(result.out[2]).toBe(`Read and edit it, then: amc agent-loop run --continue-from abc-123 --note '${join(dir, "it'\\''s here.md")}' '<your first task>'`);
  });

  it("passes no out and force false when the options are absent", async () => {
    fake.result = { path: "p.md", forkSessionId: "fork-2" };
    await run(["abc-123", "--provider", "stub"]);
    const options = (fake.calls[0] as [string, string, Record<string, unknown>])[2];
    expect(options).not.toHaveProperty("out");
    expect(options.force).toBe(false);
  });

  it("reports a non-Error throw as text", async () => {
    fake.result = { path: "p.md", forkSessionId: "fork-3" };
    vi.spyOn(process, "cwd").mockImplementationOnce(() => { throw "plain string failure"; });
    const result = await run(["abc-123", "--provider", "stub"]);
    expect(result.errors).toEqual(["plain string failure"]);
    expect(result.exitCode).toBe(1);
  });
});
