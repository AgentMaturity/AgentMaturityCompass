import * as choices from "../src/setup/terminalChoices.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { renderNativeGuideCommand } from "../src/setup/nativeFirstUseGuide.js";
import { prepareSkillTurn } from "../src/skills/skillTurn.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

// This is a composition regression, not a real PTY, provider or signed-session
// acceptance. The child is simulated; its actual emitted argv selects the real
// filesystem skill resolver so dropping --credentials-home is observable.
// Operational command audit has its own signed-publication regression suite.
vi.mock("../src/setup/nativeChatCopies.js", async original => ({
  ...await original<typeof import("../src/setup/nativeChatCopies.js")>(), endsEarlier: () => null
}));
vi.mock("../src/setup/nativeInteractiveCommandAudit.js", async original => ({
  ...await original<typeof import("../src/setup/nativeInteractiveCommandAudit.js")>(),
  runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run()
}));

const seam = vi.hoisted(() => ({
  answers: [] as string[],
  commands: [] as { executable: string; argv: string[]; cwd: string; shell: boolean; stdin: string | null; trustEnv: string | undefined; amcHome?: string; checkpointDir?: string }[],
  /** `stdin` is what chat piped to the child (the turn prompt, `run -`), or null when the child's stdin was not piped. */
  onCommand: null as null | ((argv: string[], cwd: string, stdin: string | null) => { code: number; stdout: string }),
  killed: [] as unknown[]
}));

vi.mock("node:readline", async importOriginal => {
  const actual = await importOriginal<typeof import("node:readline")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, createInterface: () => {
    const terminal = new EventEmitter();
    let closed = false;
    return Object.assign(terminal, {
      question: (_prompt: string, _options: unknown, answer: (line: string) => void) => {
        queueMicrotask(() => answer(seam.answers.shift() ?? "/exit"));
      },
      close: () => { if (!closed) { closed = true; terminal.emit("close"); } }
    });
  } };
});

vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  return { ...actual, spawn: (executable: string, argv: string[], options: { cwd: string; shell: boolean; env: NodeJS.ProcessEnv; stdio?: unknown[] }) => {
    if (options.env?.AMC_CHAT_NEXT_RUN === "1") throw new Error("This chat starts no program before its question.");
    // As a real child: a piped stdin exists and is read to EOF before the turn runs; otherwise there is none.
    const stdin = Array.isArray(options.stdio) && options.stdio[0] === "pipe" ? new PassThrough() : null;
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout: new PassThrough(), stderr: new PassThrough(),
      kill: (signal: unknown) => { seam.killed.push(signal); return true; }
    });
    const command = { executable, argv: [...argv], cwd: options.cwd, shell: options.shell, stdin: null as string | null, trustEnv: options.env.AMC_TRUST_WORKSPACE,
      amcHome: options.env.AMC_HOME, checkpointDir: options.env.AMC_CONTROL_CHECKPOINT_DIR };
    seam.commands.push(command);
    const settle = (input: string | null): void => {
      command.stdin = input;
      let result: { code: number; stdout: string };
      try { result = seam.onCommand?.(argv, options.cwd, input) ?? { code: 1, stdout: "{}" }; }
      catch { result = { code: 1, stdout: "{}" }; }
      child.stdout.end(result.stdout);
      child.stderr.end();
      queueMicrotask(() => child.emit("close", result.code));
    };
    if (stdin === null) queueMicrotask(() => settle(null));
    else { let input = ""; stdin.on("data", (chunk: Buffer) => { input += chunk.toString("utf8"); }); stdin.on("end", () => settle(input)); }
    return child;
  } };
});

function option(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index < 0 ? undefined : argv[index + 1];
}

describe("AMC-1512 native home propagation through the chat composition seam", () => {
  let root: string;
  let workspace: string;
  let home: string;
  let file: string;
  let priorInput: PropertyDescriptor | undefined;
  let priorOutput: PropertyDescriptor | undefined;
  let logs: string[];
  let errors: string[];
  let loaded: { ok: boolean; sourcePath: string | null; body: string | null }[];
  const secret = "synthetic-home-propagation-secret-never-render";
  const fail = vi.fn();

  function skill(base: string, name: string, body: string): string {
    const directory = join(base, "skills", name);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "SKILL.md");
    writeFileSync(path, `---\nname: ${name}\ndescription: Fixture ${name}\n---\n${body}\n`);
    return path;
  }
  function options(extra: Partial<NativeChatOptions> = {}): NativeChatOptions {
    return { workspace, agentId: "reviewer", provider: "stub", credentialsHome: home,
      credentialsFile: file, env: {}, userEnvPath: join(root, "absent-user.env"), ...extra };
  }
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "amc-native-home-propagation-")));
    workspace = join(root, "workspace");
    home = join(root, "shared home with 'quote'");
    const secrets = join(root, "independent credential store");
    mkdirSync(join(workspace, ".amc"), { recursive: true });
    writeFileSync(join(workspace, ".amc", "amc.config.yaml"), "profile: dev\n");
    trustFolderForTest(workspace); // HP-19: skills load only from a folder this machine trusts
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(secrets, { mode: 0o700 });
    file = join(secrets, "selected.yaml");
    writeFileSync(file, `OPENAI_API_KEY: ${secret}\n`, { mode: 0o600 });
    priorInput = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    priorOutput = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    seam.answers = []; seam.commands = []; seam.killed = [];
    logs = []; errors = []; loaded = []; fail.mockReset();
    seam.onCommand = (argv, cwd, stdin) => {
      // `run -`: the turn prompt arrives on stdin, never as an argv word (SH-UI-01).
      const prompt = argv[argv.indexOf("--") + 1] === "-" ? stdin ?? "" : argv[argv.indexOf("--") + 1]!;
      const result = prepareSkillTurn({ workspace: cwd, amcHome: option(argv, "--credentials-home"), prompt });
      loaded.push({ ok: result.ok, sourcePath: result.ok ? result.loaded?.sourcePath ?? null : null,
        body: result.ok ? result.loaded?.body ?? null : null });
      return { code: result.ok ? 0 : 1, stdout: JSON.stringify({
        sessionId: option(argv, "--session") ?? "simulated-child-session",
        driverStatus: result.ok ? "idle" : "failed",
        assistantText: loaded.map(item => item.body ?? "No skill loaded"),
        endings: [{ reason: result.ok ? "complete" : "error" }],
        validation: { status: "not-requested" }
      }) };
    };
  });
  afterEach(() => {
    if (priorInput) Object.defineProperty(process.stdin, "isTTY", priorInput);
    else Reflect.deleteProperty(process.stdin, "isTTY");
    if (priorOutput) Object.defineProperty(process.stdout, "isTTY", priorOutput);
    else Reflect.deleteProperty(process.stdout, "isTTY");
    seam.onCommand = null;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it.each([true, false])("keeps a home-only skill available on both turns and resume with detailed startup %s", async pro => {
    vi.spyOn(choices, "seesAll").mockReturnValue(pro);
    const amcHome = process.env.AMC_HOME!, checkpoints = join(root, "checkpoint-store");
    vi.stubEnv("AMC_HOME", relative(process.cwd(), amcHome));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", relative(process.cwd(), checkpoints));
    const path = skill(home, "home-only", "Shared instructions selected by the operator.");
    seam.answers = ["/home-only first", "/home-only second", "/exit"];
    vi.stubEnv("AMC_TRUST_WORKSPACE", "1");
    await runNativeInteractiveSession(options({ trustWorkspace: true }), { log: line => logs.push(line), error: line => errors.push(line), fail });
    expect(fail).not.toHaveBeenCalled();
    expect(seam.commands).toHaveLength(2);
    expect(loaded).toEqual([
      { ok: true, sourcePath: path, body: "Shared instructions selected by the operator.\n" },
      { ok: true, sourcePath: path, body: "Shared instructions selected by the operator.\n" }
    ]);
    for (const command of seam.commands) {
      expect(command.amcHome).toBe(amcHome);
      expect(command.checkpointDir).toBe(checkpoints);
      expect(command.shell).toBe(false);
      expect(command.cwd).toBe(workspace);
      expect(command.argv).not.toContain("--trust-workspace");
      expect(command.trustEnv).toBeUndefined();
      expect(option(command.argv, "--credentials-home")).toBe(home);
      expect(option(command.argv, "--credentials-file")).toBe(file);
      // The prompt travels on stdin (`run -`); the old argv-word prompt let a bare "-" read an empty stdin (SH-UI-01).
      expect(command.argv.at(-1)).toBe("-");
      expect(command.stdin).toMatch(/^\/home-only /);
    }
    expect(option(seam.commands[1]!.argv, "--session")).toBe("simulated-child-session");
    const resume = logs.find(line => line.startsWith(pro ? "Continue in this folder:" : "Go on in this folder:"));
    expect(resume).toContain("--trust-workspace");
    expect(resume).toContain(renderNativeGuideCommand({ cwd: workspace, argv: ["--credentials-home", home] }));
    expect(resume).toContain(renderNativeGuideCommand({ cwd: workspace, argv: ["--credentials-file", file] }));
    expect(resume).toContain("--session simulated-child-session");
    expect([...logs, ...errors].join("\n")).not.toContain(secret);
    expect(seam.killed).toEqual([]);
    expect(logs.join("\n")).toContain(pro ? "Usage: no model requests yet" : "Used in this chat: no model requests yet.");
  });

  it("preserves the same home on an explicitly resumed session while workspace skills still win", async () => {
    skill(home, "review", "Shared version.");
    const workspacePath = skill(join(workspace, ".amc"), "review", "Workspace override.");
    seam.answers = ["/review resumed task", "/exit"];
    await runNativeInteractiveSession(options({ session: "existing-simulated-session" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).not.toHaveBeenCalled();
    expect(seam.commands).toHaveLength(1);
    expect(option(seam.commands[0]!.argv, "--session")).toBe("existing-simulated-session");
    expect(option(seam.commands[0]!.argv, "--credentials-home")).toBe(home);
    expect(loaded).toEqual([{ ok: true, sourcePath: workspacePath, body: "Workspace override.\n" }]);
  });

  it("does not treat the credential file's directory as an implicit shared skill home", async () => {
    const workspacePath = skill(join(workspace, ".amc"), "local", "Workspace instructions.");
    seam.answers = ["/local task", "/exit"];
    await runNativeInteractiveSession(options({ credentialsHome: undefined }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).not.toHaveBeenCalled();
    expect(seam.commands).toHaveLength(1);
    expect(option(seam.commands[0]!.argv, "--credentials-home")).toBeUndefined();
    expect(option(seam.commands[0]!.argv, "--credentials-file")).toBe(file);
    expect(loaded[0]?.sourcePath).toBe(workspacePath);
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).not.toContain("--credentials-home");
  });

  it.each([true, false])("shows only the configured credential reference and source before use with detailed startup %s", async pro => {
    vi.spyOn(choices, "seesAll").mockReturnValue(pro);
    seam.answers = pro ? ["/exit"] : ["/status all", "/exit"];
    await runNativeInteractiveSession(options({ provider: "openai", model: "fixture-model", credential: "OPENAI_API_KEY" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).not.toHaveBeenCalled();
    expect(seam.commands).toEqual([]);
    expect(logs.join("\n")).toContain("Key name: OPENAI_API_KEY. Source: file.");
    expect(logs.join("\n")).toContain("AMC has not checked access yet.");
    expect([...logs, ...errors].join("\n")).not.toContain(secret);
  });

  it("stops on a mismatched resumed result and retains only the previously known reference", async () => {
    seam.answers = ["task", "must not be submitted", "/exit"];
    seam.onCommand = () => ({ code: 0, stdout: JSON.stringify({ sessionId: "wrong-session", driverStatus: "idle", assistantText: ["Unadmitted reply"] }) });
    await runNativeInteractiveSession(options({ session: "known-session" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).toHaveBeenCalledOnce();
    expect(seam.commands).toHaveLength(1);
    expect(errors.join("\n")).toContain("SESSION_MISMATCH");
    expect(logs.join("\n")).not.toContain("Unadmitted reply");
    expect(logs.join("\n")).not.toContain("wrong-session");
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).toContain("--session known-session");
  });
  it("does not adopt the parent as a new fork or submit another task after the bad result", async () => {
    seam.answers = ["/fork", "forked task", "must not be submitted", "/exit"];
    seam.onCommand = () => ({ code: 0, stdout: JSON.stringify({ sessionId: "parent-session", driverStatus: "idle", assistantText: ["Not a fork reply"] }) });
    await runNativeInteractiveSession(options({ session: "parent-session" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).toHaveBeenCalledOnce();
    expect(seam.commands).toHaveLength(1);
    expect(option(seam.commands[0]!.argv, "--fork-from")).toBe("parent-session");
    expect(errors.join("\n")).toContain("FORK_IDENTITY_INVALID");
    expect(logs.join("\n")).not.toContain("Not a fork reply");
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).toContain("--session parent-session");
  });
  it("adopts a distinct fork child and uses that exact reference on the next operator task", async () => {
    seam.answers = ["/fork", "forked task", "follow-up", "/exit"];
    seam.onCommand = () => ({ code: 0, stdout: JSON.stringify({ sessionId: "new-child-session", driverStatus: "idle", assistantText: ["Child reply"] }) });
    await runNativeInteractiveSession(options({ session: "parent-session" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).not.toHaveBeenCalled();
    expect(seam.commands).toHaveLength(2);
    expect(option(seam.commands[0]!.argv, "--fork-from")).toBe("parent-session");
    expect(option(seam.commands[1]!.argv, "--session")).toBe("new-child-session");
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).toContain("--session new-child-session");
  });
  it("stops when a closed child reports running instead of printing an adopted reply", async () => {
    seam.answers = ["task", "must not be submitted", "/exit"];
    seam.onCommand = () => ({ code: 0, stdout: JSON.stringify({ sessionId: "unusable-session", driverStatus: "running", assistantText: ["Unadmitted reply"] }) });
    await runNativeInteractiveSession(options(), { log: line => logs.push(line), error: line => errors.push(line), fail });
    expect(fail).toHaveBeenCalledOnce();
    expect(seam.commands).toHaveLength(1);
    expect(errors.join("\n")).toContain("RESULT_STATE_INVALID");
    expect(logs.join("\n")).not.toContain("Unadmitted reply");
    expect(logs.some(line => line.startsWith("Go on in this folder:"))).toBe(false);
  });
  it("keeps a valid matching failed outcome visible without claiming completion", async () => {
    seam.answers = ["task", "/exit"];
    seam.onCommand = () => ({ code: 1, stdout: JSON.stringify({ sessionId: "known-session", driverStatus: "failed",
      assistantText: [], endings: [{ reason: "error" }], validation: { status: "unavailable" } }) });
    await runNativeInteractiveSession(options({ session: "known-session" }), {
      log: line => logs.push(line), error: line => errors.push(line), fail
    });
    expect(fail).toHaveBeenCalledOnce();
    // 83635b333: the per-turn session line became the footer under the reply and the exit summary.
    expect(logs.join("\n")).toMatch(/no reply recorded · turn \S+ error/);
    expect(logs.join("\n")).toContain("The last answer did not come to its end.");
    expect(errors.join("\n")).toContain("AMC could not finish. Type /inspect or /verify to check what AMC recorded.");
    expect(logs.find(line => line.startsWith("Go on in this folder:"))).toContain("--session known-session");
  });
});
