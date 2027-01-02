/**
 * P1-65 debt (pending-checks.md): `amc a4` (src/cli-a4-commands.ts) run in process, each leaf through `serveA4`. The
 * preview gate and the identity flags refuse first; identity comes only from a private, non-link login token file; a
 * retry with the same --request-id answers the recorded result; refusals exit 1, verify exits by verdict; export
 * stays inside the workspace.
 */
import { tmpdir } from "node:os";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { registerA4Commands } from "../../src/cli-a4-commands.js";
import { loginAs } from "../governor/governanceFixture.js";
import { a4Workspace, A4Project, type A4Workspace } from "./a4Harness.js";

vi.setConfig({ testTimeout: 120_000 });
let ws: A4Workspace;
let carol: { tokenFile: string; userId: string };
let project: A4Project;

async function startProject(): Promise<void> {
  ws = a4Workspace();
  carol = loginAs(ws.workspace, "carol", ["OWNER"]);
  project = await A4Project.create(ws.workspace, { userId: carol.userId }, "P1-65 CLI project");
  vi.spyOn(process, "cwd").mockReturnValue(ws.workspace);
}
afterEach(() => { vi.restoreAllMocks(); });

/** One `amc a4 …` command line; its exit code (process.exit or process.exitCode) and what it printed. */
async function amc(...args: string[]): Promise<{ code: number; out: string; err: string; json: Record<string, unknown> | null }> {
  const out: string[] = [], err: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...line: unknown[]) => { out.push(line.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...line: unknown[]) => { err.push(line.join(" ")); });
  let exited: number | null = null;
  const exit = vi.spyOn(process, "exit").mockImplementation(((value?: number) => { exited ??= value ?? 0; }) as never);
  const before = process.exitCode;
  process.exitCode = undefined;
  try {
    const program = new Command().exitOverride();
    registerA4Commands(program);
    await program.parseAsync(["node", "amc", "a4", ...args]);
    const code = exited ?? Number(process.exitCode ?? 0);
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(out.join("\n")) as Record<string, unknown>; } catch { /* text output */ }
    return { code, out: out.join("\n"), err: err.join("\n"), json };
  } finally {
    process.exitCode = before;
    exit.mockRestore();
  }
}

describe("refusals before any route", () => {
  beforeEach(startProject);
  test("preview off refuses a leaf with A4_PREVIEW_DISABLED, exit 1", async () => {
    vi.stubEnv("AMC_A4_PREVIEW", "0");
    const result = await amc("list", "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: "A4_PREVIEW_DISABLED" });
    vi.stubEnv("AMC_A4_PREVIEW", "1");
  });
  test.each([["--username", "carol"], ["--roles", "OWNER"], ["--user-id", "u-1"]])("%s is refused (IDENTITY_FLAG_REFUSED)", async (flag, value) => {
    const result = await amc("list", flag, value, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: "IDENTITY_FLAG_REFUSED" });
  });
});

describe("the login token file", () => {
  beforeEach(startProject);
  test("a private token file reads as its user", async () => {
    const result = await amc("list", "--session-token-file", carol.tokenFile, "--json");
    expect(result.code).toBe(0);
    expect(JSON.stringify(result.json)).toContain(project.projectId);
  });
  test("a symbolic link to the token file is refused (A4_SESSION_REQUIRED)", async () => {
    const link = join(ws.workspace, "..", "carol-link.token");
    symlinkSync(carol.tokenFile, link);
    const result = await amc("list", "--session-token-file", link, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ code: "A4_SESSION_REQUIRED", error: expect.stringContaining("symbolic link") });
  });
  test("a 0644 token file is refused (A4_SESSION_REQUIRED)", async () => {
    const open = join(ws.workspace, "..", "carol-open.token");
    copyFileSync(carol.tokenFile, open); chmodSync(open, 0o644);
    const result = await amc("list", "--session-token-file", open, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ code: "A4_SESSION_REQUIRED" });
  });
  test("a write without a token file is a usage error (commander requires --session-token-file)", async () => {
    await expect(amc("hold", project.projectId, "--reason", "r", "--expect-head-seq", "0")).rejects.toThrow(/session-token-file/);
  });
});

describe("writes, replay and exit codes", () => {
  beforeEach(startProject);
  test("a hold shows its reason on one line and a repeated request names the original answer", async () => {
    const args = ["hold", project.projectId, "--expect-head-seq", String(await project.sync()),
      "--session-token-file", carol.tokenFile, "--reason", "Review\nMonday", "--request-id", "reviewonmonday"];
    const first = await amc(...args);
    expect(first.code, first.err).toBe(0);
    expect(first.out).toContain(`on ${project.projectId} at seq`);
    expect(first.out).not.toContain("the answer to an earlier request");
    const replay = await amc(...args);
    expect(replay.code, replay.err).toBe(0);
    expect(replay.out).toContain("(the answer to an earlier request with this request id)");
    const held = await amc("show", project.projectId);
    expect(held.code, held.err).toBe(0);
    expect(held.out).toContain("on hold (Review\\u000aMonday)");
    expect((await amc("list")).out).toContain(`P1-65 CLI project (${project.projectId}): aspire, asked, on hold`);
    expect((await amc("guide", project.projectId)).out).toContain("; on hold.");
  });

  test("readiness names the open work for the current stage and shows the same next action as the guide", async () => {
    const status = await amc("readiness", project.projectId, "--json");
    expect(status.code, status.err).toBe(0);
    const label = (status.json?.nextAction as { label: string }).label;
    expect(label.length).toBeGreaterThan(0);
    const text = await amc("readiness", project.projectId, "--stage", "aspire");
    expect(text.code, text.err).toBe(0);
    expect(text.out).toContain(`A4 readiness for ${project.projectId} at aspire: ${String(status.json?.status)}`);
    expect(text.out).toContain(`Next: ${label}`);
    const guide = await amc("guide", project.projectId, "--json");
    expect(guide.json).toMatchObject({ nextAction: { label }, project: { projectId: project.projectId, stage: "aspire", hold: false }, openGates: [] });
  });

  test("a project with other members names the open vote and refuses changes against a different binding", async () => {
    await project.sync();
    await project.addMember(carol, ws.alice);
    await project.proposeAspire();
    const gate = await project.openGate(carol);
    const shown = await amc("show", project.projectId);
    expect(shown.code, shown.err).toBe(0);
    expect(shown.out).toContain(`Gate direction ${gate.gateId}: PENDING`);
    expect(shown.out).toContain("Who approves: someone other than the person who wrote, built or asked for each step");
    const guide = await amc("guide", project.projectId);
    expect(guide.out).toContain(`--expect-gate-seq ${gate.gateSeq} --expect-binding-digest ${gate.bindingDigest}`);
    const request = await amc("request-changes", "--gate", gate.gateId, "--expect-gate-seq", String(gate.gateSeq),
      "--expect-binding-digest", "0".repeat(64), "--finding", "high: No owner", "--reason", "Review",
      "--session-token-file", carol.tokenFile, "--json");
    expect(request.code).toBe(1);
    expect(request.json).toMatchObject({ ok: false, code: "A4_GATE_STALE", detail: { moved: ["request"] } });
    expect(await project.sync()).toBe(gate.gateSeq);
  });

  test.each(["approve", "deny"])("%s refuses an unknown gate without changing the project", async verdict => {
    const before = await project.sync();
    const result = await amc(verdict, "--gate", "a4gate_" + "a".repeat(32), "--expect-gate-seq", "1",
      "--expect-binding-digest", "b".repeat(64), "--reason", "Reviewed", "--session-token-file", carol.tokenFile, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: "A4_GATE_NOT_FOUND" });
    expect(await project.sync()).toBe(before);
  });

  test("new records one job and returns the same plan on retry", async () => {
    const args = ["new", "Read the visit list", "--name", "Visits", "--session-token-file", carol.tokenFile, "--request-id", "visitplan0001", "--json"];
    const first = await amc(...args);
    expect(first.code, first.err).toBe(0);
    expect(first.json).toMatchObject({ name: "Visits", projectId: expect.any(String), headSeq: expect.any(Number) });
    const again = await amc(...args);
    expect(again.code, again.err).toBe(0);
    expect(again.json).toEqual(first.json);
  });

  test("a retry with the same --request-id answers the recorded result (replay), once recorded", async () => {
    const args = ["hold", project.projectId, "--reason", "P1-65 replay", "--expect-head-seq", String(await project.sync()),
      "--session-token-file", carol.tokenFile, "--request-id", "p165replay0001", "--json"];
    const first = await amc(...args);
    expect(first.code, first.out + first.err).toBe(0);
    const second = await amc(...args);
    expect(second.code).toBe(0);
    expect(second.json).toMatchObject({ seq: first.json?.seq, kind: first.json?.kind, replay: true });
  });
  test("a stale --expect-head-seq is refused, exit 1", async () => {
    const result = await amc("hold", project.projectId, "--reason", "stale", "--expect-head-seq", "999",
      "--session-token-file", carol.tokenFile, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: expect.stringMatching(/STALE|SEQ/) });
  });
  test("verify of a project exits by verdict: integrity passes, untrusted without a trust list is not exit 0", async () => {
    const result = await amc("verify", project.projectId, "--json");
    expect(result.code).not.toBe(0);
    expect(result.json).toMatchObject({ integrity: { status: "pass" }, trusted: false });
  });
  test("verify of a file that does not exist exits 1", async () => {
    expect((await amc("verify", join(ws.workspace, "missing.amcbundle"), "--json")).code).toBe(1);
  });
});

describe("export containment", () => {
  beforeEach(startProject);
  test("--out outside the workspace is refused", async () => {
    const result = await amc("export", project.projectId, "--run", "r1", "--out", "../outside.amcbundle", "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false });
  });
  test("--out through a symlinked directory leading outside is refused", async () => {
    const outside = join(ws.workspace, "..", "outside-dir"); mkdirSync(outside);
    symlinkSync(outside, join(ws.workspace, "linked"));
    const result = await amc("export", project.projectId, "--run", "r1", "--out", "linked/x.amcbundle", "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: "INPUT_INVALID", error: expect.stringContaining("symbolic link") });
  });
  test("--out naming a symbolic link is refused", async () => {
    symlinkSync(join(ws.workspace, "..", "target.amcbundle"), join(ws.workspace, "out.amcbundle"));
    const result = await amc("export", project.projectId, "--run", "r1", "--out", "out.amcbundle", "--json");
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({ ok: false, code: "INPUT_INVALID", error: expect.stringContaining("symbolic link") });
  });
  test("a run id that is not one path segment is a usage error", async () => {
    await expect(amc("export", project.projectId, "--run", "../r1", "--out", "x.amcbundle")).rejects.toThrow(/run id/);
  });
});

describe("before signing in", () => {
  const id = "a4p_" + "1".repeat(32), gate = "a4gate_" + "2".repeat(32), release = "a4r_" + "3".repeat(32);
  const head = ["--expect-head-seq", "7"];
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "amc-before-login-"));
    vi.spyOn(process, "cwd").mockReturnValue(folder);
    vi.stubEnv("AMC_A4_PREVIEW", "1");
  });
  afterEach(() => { vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });

  test("the guide names the first decisions a person alone can make and when someone else must decide", async () => {
    const result = await amc("guide");
    expect(result.code).toBe(0);
    expect(result.out).toContain("while the risk is low or medium: both of Aspire, and the direction of Assemble.");
    expect(result.out).toContain("All others need a second person");
  });

  test.each([
    ["complete", id, "--stage", "aspire", "--gate", gate],
    ["resume", id, "--reason", "Ready"],
    ["reopen", id, "--to-stage", "aspire", "--reason", "New brief"],
    ["tune", id, "--reason", "Change scope", "--capability-change", "--mechanic-plan", "plan-1"],
    ["retire", id, "--reason", "Done", "--acceptance-note", "Closed"],
    ["members", id, "--member", "LOCAL_USER:pat", "--project-role", "OWNER", "--event", "roles_changed"],
    ["gate-policy", id, "--apply", gate],
    ["release", id, "--gate", gate],
    ["deploy", "verify", id, release, "--environment", "staging"],
    ["rollback", id, release, "--environment", "production", "--preview"],
    ["rollback", id, release, "--environment", "staging", "--reason", "Restore", "--to-release", release, "--confirm-manifest", "m1"]
  ])("%s requires a fresh login and keeps the private file name out of its answer (%#)", async (...args) => {
    const token = join(folder, "private-login");
    const result = await amc(...args, ...head, "--session-token-file", token, "--json");
    expect(result.code).toBe(1);
    expect(result.json).toEqual({ ok: false, code: "A4_SESSION_REQUIRED",
      error: "The session token file could not be opened. Run `amc approvals login` for a new token file." });
    expect(result.err).toBe("");
  });

  test("confirming a rollback asks for the reason before using the login", async () => {
    const result = await amc("rollback", id, release, "--environment", "production", ...head, "--session-token-file", join(folder, "login"));
    expect(result.code).toBe(1);
    expect(result.err).toContain("INPUT_INVALID: Confirming a rollback needs --reason (or run --preview first).");
  });

  test.each(["[]", "null", "3"])("a policy proposal must be an object when its file contains %s", async data => {
    const file = join(folder, "policy.json");
    writeFileSync(file, data);
    const result = await amc("gate-policy", id, "--propose", file, ...head, "--session-token-file", join(folder, "login"), "--json");
    expect(result.code).toBe(1);
    expect(result.json).toEqual({ ok: false, code: "INPUT_INVALID", error: "The gate policy must be a JSON object." });
  });

  test("the deployment receipt must be a regular file of at most 256 KiB", async () => {
    const file = join(folder, "receipt.json");
    writeFileSync(file, "{}" + " ".repeat(256 * 1024));
    const result = await amc("deploy", "record", id, release, "--receipt", file, ...head, "--session-token-file", join(folder, "login"), "--json");
    expect(result.code).toBe(1);
    expect(result.json).toEqual({ ok: false, code: "INPUT_INVALID", error: `The receipt ${file} could not be read: not a regular file of at most 256 KiB` });
  });
});
