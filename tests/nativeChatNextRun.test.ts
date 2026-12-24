/** The program for the next question loads before the question is there: it reads nothing until then, and leaves nothing when no question comes. */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vitest";
import { CHAT_NEXT_RUN_ENV, createNextRun, questionHasCome } from "../src/setup/nativeChatNextRun.js";
import { initWorkspace } from "../src/workspace.js";

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function program(): ChildProcess & { readonly kill: ReturnType<typeof vi.fn> } {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as never;
}

test("the same switches get the waiting program once, other switches stop it", () => {
  const next = createNextRun(), first = program(), second = program();
  next.prepare(["run", "a"], () => first);
  next.prepare(["run", "a"], () => { throw new Error("one is enough"); });
  expect(next.take(["run", "a"])).toBe(first);
  expect(next.take(["run", "a"])).toBeNull();
  next.prepare(["run", "a"], () => second);
  expect(next.take(["run", "b"])).toBeNull();
  expect(second.kill).toHaveBeenCalledOnce();
  next.stop();
  expect(first.kill).not.toHaveBeenCalled(); // it belongs to the question
});

test("a program that ended, could not start or waited ten minutes is not used", () => {
  vi.useFakeTimers();
  const next = createNextRun(), ended = program(), broken = program(), old = program();
  next.prepare(["run"], () => ended);
  Object.assign(ended, { exitCode: 1 });
  expect(next.take(["run"])).toBeNull();
  next.prepare(["run"], () => { throw new Error("no more programs"); });
  expect(next.take(["run"])).toBeNull();
  next.prepare(["run"], () => broken);
  broken.emit("error", new Error("not found"));
  expect(next.take(["run"])).toBeNull();
  next.prepare(["run"], () => old);
  vi.advanceTimersByTime(10 * 60_000 - 1);
  expect(old.kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(old.kill).toHaveBeenCalledOnce();
  expect(next.take(["run"])).toBeNull();
});

test("a program waits for its question only when the chat asks for it", async () => {
  expect(await questionHasCome("agent-loop run", new PassThrough())).toBe(true);
  vi.stubEnv(CHAT_NEXT_RUN_ENV, "1");
  expect(await questionHasCome("verify", new PassThrough())).toBe(true); // a check never waits and never ends early
  vi.stubEnv(CHAT_NEXT_RUN_ENV, "1");
  const words = new PassThrough(), come = questionHasCome("agent-loop run", words);
  expect(process.env[CHAT_NEXT_RUN_ENV]).toBeUndefined(); // the programs that it starts do not wait
  words.end("What is missing?");
  expect(await come).toBe(true);
  expect(String(words.read())).toBe("What is missing?");
  vi.stubEnv(CHAT_NEXT_RUN_ENV, "1");
  const nothing = new PassThrough(), left = questionHasCome("agent-loop run", nothing);
  nothing.end();
  expect(await left).toBe(false);
});

const passphrase = "next-run-fixture-passphrase";
function folder(): { readonly root: string; readonly early: () => ChildProcess } {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase); vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-next-run-"))); roots.push(root, `${root}-controls`);
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  mkdirSync(join(root, "credentials"), { mode: 0o700 });
  writeFileSync(join(root, "credentials", "refs.yaml"), "{}\n", { mode: 0o600 });
  return { root, early: () => spawn(process.execPath, [resolve("dist/cli.js"), "agent-loop", "run", "--provider", "stub", "--tools", "echo", "--max-steps", "2", "--max-tokens", "64", "--no-delegate",
    "--credentials-home", join(root, "credentials"), "--credentials-file", join(root, "credentials", "refs.yaml"), "--keep-open", "--json", "--stream", "--", "-"],
  { cwd: root, stdio: "pipe", env: { ...process.env, AMC_CONTROL_CHECKPOINT_DIR: `${root}-controls`, AMC_AGENT_ID: "default", AMC_HOME: join(root, "home"), AMC_TRUST_WORKSPACE: "1", NO_COLOR: "1", [CHAT_NEXT_RUN_ENV]: "1" } }) };
}
/** Every file of the folder with the sum of its bytes. */
const files = (root: string): string[] => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name)).sort().map(path => `${path} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
async function ending(child: ChildProcess, words: string): Promise<{ readonly code: number | null; readonly out: string; readonly err: string }> {
  let out = "", err = "";
  child.stdout!.on("data", (part: Buffer) => { out += part.toString("utf8"); });
  child.stderr!.on("data", (part: Buffer) => { err += part.toString("utf8"); });
  child.stdin!.end(words);
  return new Promise(done => { child.once("close", code => { done({ code, out, err }); }); });
}
/** Long enough for the program to load and to wait. */
const LOADED_MS = 6_000;

test.skipIf(process.platform === "win32")("a program that gets no question leaves no file, no row and no word", async () => {
  const { root, early } = folder(), before = files(root);
  const left = early();
  await pause(LOADED_MS);
  expect(left.exitCode).toBeNull();
  expect(files(root)).toEqual(before);
  expect(await ending(left, "")).toEqual({ code: 1, out: "", err: "" });
  expect(files(root)).toEqual(before);
}, 60_000);

test.skipIf(process.platform === "win32")("what changed in the folder while the program waited counts for the question", async () => {
  const { root, early } = folder();
  /** What the record says about the signed checks of the folder. */
  const checks = async (child: ChildProcess): Promise<unknown> => {
    const { code, out, err } = await ending(child, "Say hello");
    expect(code, err).toBe(0);
    return (JSON.parse(out) as { turnChecks: { verifyOnStop: string }[] }).turnChecks[0]!.verifyOnStop;
  };
  const same = early();
  await pause(LOADED_MS);
  expect(await checks(same)).toBe("no-checks");
  const changed = early();
  await pause(LOADED_MS);
  appendFileSync(join(root, ".amc", "tools.yaml"), "\n# changed after it was signed\n");
  expect(await checks(changed)).toBe("config-unverified");
}, 90_000);
