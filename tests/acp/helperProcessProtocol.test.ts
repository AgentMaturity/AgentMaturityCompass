import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { enabledHelper, installation, offers } from "../../src/acp/client/helpers.js";
import { SessionService } from "../../src/session/sessionService.js";
import { programStudio } from "../programHarness.js";
// Keep this below the harness, which replaces the start of programs only for what is imported after it.
import { answer, checkSignIn, signedInVersion, type ProgramAccess } from "../../src/acp/client/helperProcess.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let studio: Awaited<ReturnType<typeof programStudio>> | undefined;
afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  if (studio) {
    await studio.close();
    rmSync(studio.home, { recursive: true, force: true });
    studio = undefined;
  }
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
  vi.unstubAllEnvs();
});

async function program() {
  // The fixture supplies the OS installation and a Node child. The pin, pipes and process group are real.
  studio = await programStudio();
  Object.defineProperty(process, "platform", { value: "darwin" });
  const { workspace, standIn } = studio;
  const pin = installation();
  if (!pin) throw new Error("Missing fixture program");
  const controller = new AbortController();
  const access: ProgramAccess = { workspace, pin, signal: controller.signal, check: () => controller.signal.throwIfAborted() };
  const script = (body: string) => writeFileSync(standIn, body);
  return { ...studio, access, script, controller };
}

test("the helper list never advertises an unverified executable or a payment method", async () => {
  const { path, verified, home, access, launches } = await program();
  expect(offers().helpers[0]).toMatchObject({ path, enabled: true, signIn: "unknown", payment: "unknown", digest: access.pin.executable.sha256 });
  expect(() => enabledHelper("claude-code")).toThrow("Waits for Anthropic");
  expect(() => enabledHelper("unlisted")).toThrow("Choose an available program");
  verified.mockReturnValue({ path, home, current: () => false });
  expect(installation()).toBeNull();
  await expect(checkSignIn(access)).rejects.toMatchObject({ code: "PROGRAM_CHANGED" });
  verified.mockReturnValue({ path, home, current: () => true });
  // One byte more, not another system program: some systems keep echo and cat in one and the same file.
  appendFileSync(path, "x");
  await expect(checkSignIn(access)).rejects.toMatchObject({ code: "PROGRAM_CHANGED" });
  verified.mockReturnValue({ path: join(home, "missing"), home, current: () => true });
  expect(installation()).toBeNull();
  verified.mockReturnValue(null);
  expect(offers().helpers[0]).toMatchObject({ enabled: false, path: null, digest: null });
  expect(launches).toEqual([]);
  Object.defineProperty(process, "platform", { value: "win32" });
  expect(() => enabledHelper("codex")).toThrow("Not on Windows yet.");
  expect(offers().helpers[0]).toMatchObject({ enabled: false, reason: "Not on Windows yet." });
}, LOADED_MS);

test("login is followed by status, and only a signed-in CLI with a valid version is accepted", async () => {
  const { access, launches, script } = await program();
  expect(await checkSignIn(access, true)).toEqual({ signIn: "in", payment: "plan", next: "ready" });
  expect(launches).toEqual([["login"], ["login", "status"]]);
  expect(await signedInVersion(access)).toBe("1.2.3");
  script('process.stderr.write("Logged in using an API key")');
  expect(await checkSignIn(access)).toMatchObject({ signIn: "in", payment: "key" });
  await expect(signedInVersion(access)).rejects.toMatchObject({ code: "PROGRAM_CHANGED" });
  script('process.stderr.write("Not logged in"); process.exitCode = 1');
  expect(await checkSignIn(access)).toEqual({ signIn: "out", payment: "unknown", next: "open-program" });
  await expect(signedInVersion(access)).rejects.toMatchObject({ code: "SIGN_IN_REQUIRED" });
  script('process.stdout.write("Logged in using ChatGPT"); process.exitCode = 2');
  expect(await checkSignIn(access)).toMatchObject({ signIn: "unknown", payment: "unknown" });
  script('process.stdout.write("x".repeat(8193))');
  await expect(checkSignIn(access)).rejects.toMatchObject({ reason: "OUTPUT_LIMIT" });
}, LOADED_MS);

test("a stop, deadline or private temporary root prevents any launch", async () => {
  const { home, access, launches, controller } = await program();
  for (const deadline of [{ wall: 0, monotonic: Infinity }, { wall: Infinity, monotonic: 0 }])
    await expect(checkSignIn({ ...access, deadline })).rejects.toMatchObject({ reason: "TIMEOUT" });
  vi.stubEnv("TMPDIR", home);
  await expect(checkSignIn(access)).rejects.toMatchObject({ reason: "STOPPED" });
  controller.abort();
  await expect(checkSignIn(access)).rejects.toMatchObject({ reason: "STOPPED" });
  expect(launches).toHaveLength(0);
}, LOADED_MS);

function recordedRequest(workspace: string, body: string) {
  // The session is recorded on the real system. Only the program's start needs the Mac.
  Object.defineProperty(process, "platform", platform);
  const session = new SessionService(workspace);
  session.open({ runtime: "claude", agentId: "default", harnessVersion: "fixture", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  const system = session.recordSystemPrompt("Answer plainly.");
  session.startTurn({ trigger: "user" });
  const message = session.recordUserMessage("Two apples.");
  const step = session.startStep();
  const prepared = session.recordRequestHeader({ providerId: "codex", model: "fixture", encoderId: "fixture", encoderVersion: 1,
    params: {}, toolSchema: null, projectionDigest: "c".repeat(64), systemPromptEventId: system.eventId,
    sourceEventIds: [system.eventId, message.eventId], projectionCutoffEventId: step.eventId, requestBytes: body });
  session.endStep({ stopReason: null, usage: null });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  session.close({ reason: "completed" });
  Object.defineProperty(process, "platform", { value: "darwin" });
  return prepared;
}

test("only recorded bytes reach stdin and oversized frames, failure exits and cancellation discard the answer", async () => {
  const { access, workspace, controller, script } = await program();
  const body = JSON.stringify([{ role: "user", text: "Two apples." }]);
  const prepared = recordedRequest(workspace, body);
  const sent = vi.fn();
  script('process.stdout.write(require("node:fs").readFileSync(0)); process.stdout.write("\\n")');
  expect(await answer(access, { prepared, sent })).toMatchObject({ text: body, retained: false });
  expect(sent).toHaveBeenCalledOnce();
  script('process.stdin.resume(); process.exitCode = 1');
  await expect(answer(access, { prepared, sent })).rejects.toMatchObject({ reason: "PROTOCOL" });
  script('process.stdin.resume(); process.stdout.write("x".repeat(1048577))');
  await expect(answer(access, { prepared, sent })).rejects.toMatchObject({ reason: "OUTPUT_LIMIT" });
  script('process.stdin.resume(); setInterval(() => {}, 1000)');
  await expect(answer(access, { prepared, sent: () => controller.abort() })).rejects.toMatchObject({ reason: "STOPPED" });
}, LOADED_MS);

test("a withdrawn permission stops a running answer, and changed bytes are never sent", async () => {
  const { access, workspace, script, launches } = await program();
  const prepared = recordedRequest(workspace, "[]");
  const sent = vi.fn();
  script('process.stdin.resume(); setInterval(() => {}, 1000)');
  const check = () => { if (sent.mock.calls.length) throw new Error("Permission withdrawn"); };
  await expect(answer({ ...access, check }, { prepared, sent })).rejects.toThrow("Permission withdrawn");
  expect(sent).toHaveBeenCalledOnce();
  expect(launches).toHaveLength(1);
  // The signed row commits to other bytes than these, so the program must not receive them.
  vi.spyOn(prepared, "toBytes").mockReturnValue(Buffer.from("changed"));
  await expect(answer(access, { prepared, sent })).rejects.toMatchObject({ reason: "RECORD_FAILED" });
  expect(sent).toHaveBeenCalledOnce();
}, LOADED_MS);

test("a file the program leaves behind is reported and kept", async () => {
  const { access, workspace, script } = await program();
  const prepared = recordedRequest(workspace, "[]");
  script('process.stdin.resume(); require("node:fs").writeFileSync("left.txt", "left"); process.stdout.write(process.cwd())');
  const { text, retained } = await answer(access, { prepared, sent: () => undefined });
  try {
    expect(retained).toBe(true);
    expect(existsSync(join(text, "left.txt"))).toBe(true);
  } finally { rmSync(text, { recursive: true, force: true }); }
}, LOADED_MS);
