import * as setupPlans from "../src/a4/planTools.js";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { onlyTools } from "../src/cli/onlyTools.js";
import { fineArgs, fineFlags, withFineOptions, withoutUnfit } from "../src/cli/fineFlags.js";
import { ranThroughProxy } from "../src/cli/throughProxy.js";
import { saidInstead, sayWord } from "../src/cli/explainWords.js";
import { backgroundCall, backgroundCallId, backgroundWords, startOfBackground } from "../src/jobs/backgroundCommand.js";
import { copyPassword, newCopyPassword, nobodyToAsk, inspectable } from "../src/cli/copyPassword.js";

const io = vi.hoisted(() => ({ snapshot: vi.fn(), spawn: vi.fn(), proxy: vi.fn(), env: vi.fn(), prompt: vi.fn(), secret: vi.fn() }));
vi.mock("../src/agent/nativeToolCapabilities.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/agent/nativeToolCapabilities.js")>(),
  selectSupportedNativeTools: () => ["fs.read", "todo", "bash", "job_start"].map((name) => ({ name }))
}));
vi.mock("../src/setup/startingRules.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/setup/startingRules.js")>(), RECORD_TOOL_NAMES: ["todo", "plan"] }));
vi.mock("../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: io.snapshot }));
vi.mock("../src/tools/builtin/askUserTool.js", async () => import("../src/utils/terminalEscape.js"));
vi.mock("../src/tools/builtin/fileAcceptance.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/tools/builtin/fileAcceptance.js")>(),
  fileExpectation: (s: string) => s === "file" }));
vi.mock("node:child_process", () => ({ spawnSync: io.spawn }));
vi.mock("../src/net/companyNetwork.js", () => ({ networkEnvironment: io.env, quietly: () => [] }));
vi.mock("../src/studio/firmProxy.js", () => ({ proxyHere: io.proxy }));
vi.mock("inquirer", () => ({ default: { prompt: io.prompt } }));
vi.mock("../src/cli/initPassphrase.js", () => ({ promptNewSecret: io.secret }));
vi.mock("../src/ops/backup/copyDesk.js", () => ({ COPY_PASSWORD_LENGTH: 16 }));
const root = process.env.AMC_HOME!,
  code = process.exitCode;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = code;
});

test("only-tools keeps record tools and rejects unsigned, missing or dependent choices", () => {
  const run = { agentId: "default", toolMode: "workspace", preset: false, delegate: false, mcp: false, code: false };
  expect(onlyTools(root, undefined, run)).toBeUndefined();
  for (const option of ["preset", "delegate", "mcp", "code"])
    expect(onlyTools(root, "bash", { ...run, [option]: true })).toContain("--only-tools");
  expect(onlyTools(root, "bash", { ...run, toolMode: "none" })).toContain("--tools workspace");
  expect(io.snapshot).not.toHaveBeenCalled();
  io.snapshot.mockReturnValueOnce({ signatureValid: false }).mockReturnValue({ signatureValid: true, digestSha256: "signed" });
  expect(onlyTools(root, "bash", run)).toContain("tools verify");
  expect(onlyTools(root, " , ", run)).toContain("at least one");
  expect(onlyTools(root, "unknown", run)).toContain("does not offer");
  expect(onlyTools(root, "job_start", run)).toContain("requires bash");
  expect(onlyTools(root, "fs.read, fs.read", run)).toEqual({ names: ["fs.read", "todo"], digest: "signed" });
  expect(onlyTools(root, "fs.read", { ...run, checks: [{ id: "lint", title: "Lint", command: "lint", timeoutMs: 1000 }] })).toContain(
    "needs bash"
  );
});

test("model flags preserve zero and drop unsupported controls when switching", () => {
  const args = ["--temperature", "0", "--top-k", "7", "--seed", "123"];
  const cmd = withFineOptions(new Command()).parse(args, { from: "user" });
  const flags = fineFlags(cmd.opts());
  expect(fineArgs(flags)).toEqual(args);
  expect(withoutUnfit("ollama", "local", flags).lost).toBe("");
  expect(withoutUnfit("anthropic", "claude", flags).lost).toContain("seed");
});

test("proxy restart is once for a terminal and never chosen by the AI", () => {
  vi.stubEnv("AMC_STARTED_BY_AI", "1");
  io.proxy.mockReturnValue({ through: "local" });
  expect(ranThroughProxy(root)).toBe(false);
  vi.stubEnv("AMC_STARTED_BY_AI", undefined);
  io.env.mockReturnValueOnce(process.env).mockReturnValue({ HTTPS_PROXY: "local" });
  expect(ranThroughProxy(root)).toBe(false);
  expect(io.spawn).not.toHaveBeenCalled();
  io.spawn.mockReturnValueOnce({ status: null }).mockReturnValue({ status: 7 });
  expect(ranThroughProxy(root)).toBe(true);
  expect(process.exitCode).toBe(1);
  expect(ranThroughProxy(root)).toBe(true);
  expect(process.exitCode).toBe(7);
});

test("background jobs keep command options and a separate bounded timeout", () => {
  expect(backgroundCall({ command: "lint" })).toEqual({ arguments: { command: "lint" }, timeoutMs: 1800000 });
  const args = { command: "lint", workdir: "app", description: "Check syntax" };
  expect(backgroundCall({ ...args, timeoutMs: 1 })).toEqual({ arguments: args, timeoutMs: 1 });
  for (const timeoutMs of [0, 7200001]) expect(() => backgroundCall({ ...args, timeoutMs })).toThrow();
  expect(backgroundWords(1)).toContain("1 minute,");
  expect(backgroundWords(60001)).toContain("2 minutes");
  expect(startOfBackground(backgroundCallId("job-123"))).toBe("job-123");
  expect(startOfBackground("123")).toBeNull();
});

test("explain reserves score numbers, resolves aliases and directs unknown words to the list", () => {
  const out = vi.spyOn(console, "log").mockImplementation(() => undefined),
    err = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(saidInstead("AMC-2.1", false)).toBe(false);
  expect(saidInstead("API-KEYS", true)).toBe(true);
  expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({
    word: "key",
    guide: expect.stringContaining("CONNECT_AIS_AND_TOOLS")
  });
  expect(sayWord("signed")).toBe(true);
  expect(out).toHaveBeenLastCalledWith(expect.stringContaining("does not show that an answer is right"));
  expect(saidInstead("", false)).toBe(true);
  expect(out).toHaveBeenLastCalledWith(expect.stringContaining("amc explain fence"));
  expect(saidInstead("unlisted", false)).toBe(true);
  expect(err).toHaveBeenCalledWith(expect.stringContaining("unlisted"));
  expect(process.exitCode).toBe(1);
});

test("a copy never prompts a pipe or asks twice when a file supplies its password", async () => {
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", undefined);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE_FILE", undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: false });
    expect(nobodyToAsk()).toBe(true);
    expect(await newCopyPassword()).toBeUndefined();
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    vi.stubEnv("AMC_BACKUP_PASSPHRASE_FILE", "private-file");
    expect(nobodyToAsk()).toBe(false);
    expect(await copyPassword()).toBeUndefined();
    expect(io.prompt).not.toHaveBeenCalled();
    vi.stubEnv("AMC_BACKUP_PASSPHRASE_FILE", undefined);
    io.prompt.mockResolvedValue({ value: " sample " });
    io.secret.mockResolvedValue("new");
    expect(await copyPassword()).toBe("sample");
    expect(await newCopyPassword()).toBe("new");
    expect(inspectable(new Error("payload decrypt failed"))).toContain("file is damaged");
    expect(inspectable(Object.assign(new Error(), { code: "SQLITE_BUSY" }))).toBe("Others work in this folder now. Try again in a minute.");
    expect(inspectable("unavailable")).toBe("unavailable");
  } finally {
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
    else Reflect.deleteProperty(process.stdin, "isTTY");
  }
});

const deskRun = { agentId: "desk", toolMode: "workspace", preset: false, delegate: false, mcp: false, code: false };

test.each([undefined, "fs.read"])("the terminal keeps the signed Setup choice with --only-tools %s", written => {
  const plan = vi.spyOn(setupPlans, "planTools").mockReturnValue(["fs.read", "grep"]);
  io.snapshot.mockReturnValue({ signatureValid: true, digestSha256: "signed" });
  expect(onlyTools(root, written, deskRun)).toEqual({ names: ["fs.read"], digest: "signed" });
  expect(plan).toHaveBeenCalledWith(root, "desk");
});

test("the terminal names the choice outside Setup and lists what this chat can have", () => {
  vi.spyOn(setupPlans, "planTools").mockReturnValue(["fs.read"]);
  io.snapshot.mockReturnValue({ signatureValid: true, digestSha256: "signed" });
  expect(onlyTools(root, "bash", deskRun)).toBe("The Setup of this agent does not name bash. This chat can have: fs.read.");
});

test.each([{ names: [], why: "advice only" }, { names: ["grep"], why: "This folder offers none" }])("the terminal offers a chat without tools for $why", ({ names, why }) => {
  vi.spyOn(setupPlans, "planTools").mockReturnValue(names);
  io.snapshot.mockReturnValue({ signatureValid: true, digestSha256: "signed" });
  const message = onlyTools(root, undefined, deskRun);
  expect(message).toContain(why);
  expect(message).toContain("Use --tools none.");
  expect(onlyTools(root, undefined, { ...deskRun, toolMode: "none" })).toBeUndefined();
});
