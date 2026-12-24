import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Command = () => Promise<void>;
type ChildCallback = (error: { code: number | string } | null, stdout: string, stderr: string) => void;
const mocks = vi.hoisted(() => ({
  commands: new Map<string, Command>(),
  execFile: vi.fn<(file: string, args: string[], options: unknown, callback: ChildCallback) => unknown>(),
  sent: vi.fn(),
  editor: undefined as unknown,
  provider: { provideTextDocumentContent: (_uri: { path: string }): string => "" },
  cancel: undefined as undefined | (() => void),
  realpath: vi.fn<(path: string) => Promise<string>>(),
  access: vi.fn(),
  stat: vi.fn(),
  lstat: vi.fn(),
  config: vi.fn(),
  input: vi.fn(),
  pick: vi.fn(),
  openDialog: vi.fn(),
  append: vi.fn(),
  showOutput: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  sendText: vi.fn(),
  createTerminal: vi.fn(),
  openDocument: vi.fn(),
  showDocument: vi.fn(),
  status: { text: "", tooltip: "", command: "", show: vi.fn(), dispose: vi.fn() },
  workspace: { isTrusted: true, workspaceFolders: [] as Array<{ name: string; uri: { fsPath: string; scheme: string } }> },
}));

const stdin = { on: vi.fn(), end: mocks.sent };
vi.mock("node:child_process", () => ({ execFile: (...args: Parameters<typeof mocks.execFile>) => { mocks.execFile(...args); return { stdin }; } }));
vi.mock("node:fs/promises", () => ({ realpath: mocks.realpath, stat: mocks.stat, lstat: mocks.lstat, access: mocks.access }));
vi.mock("vscode", () => ({
  workspace: {
    get isTrusted() { return mocks.workspace.isTrusted; },
    get workspaceFolders() { return mocks.workspace.workspaceFolders; },
    getConfiguration: () => ({ get: mocks.config }),
    openTextDocument: mocks.openDocument,
    getWorkspaceFolder: (uri: { fsPath: string }) => mocks.workspace.workspaceFolders.find((one) => uri.fsPath.startsWith(one.uri.fsPath)),
    registerTextDocumentContentProvider: (_scheme: string, provider: typeof mocks.provider) => { mocks.provider = provider; return { dispose: vi.fn() }; },
  },
  commands: {
    registerCommand: (key: string, callback: Command) => {
      mocks.commands.set(key, callback);
      return { dispose: vi.fn() };
    },
  },
  Uri: { parse: (value: string) => ({ path: decodeURIComponent(value.slice(value.indexOf(":") + 1)) }) },
  ViewColumn: { Beside: -2 },
  ProgressLocation: { Notification: 15 },
  window: {
    get activeTextEditor() { return mocks.editor; },
    withProgress: (_options: unknown, work: (progress: unknown, token: unknown) => unknown) =>
      work({}, { onCancellationRequested: (stop: () => void) => { mocks.cancel = stop; } }),
    createOutputChannel: () => ({ appendLine: mocks.append, show: mocks.showOutput, clear: vi.fn(), dispose: vi.fn() }),
    createStatusBarItem: () => mocks.status,
    createTerminal: mocks.createTerminal,
    showErrorMessage: mocks.error,
    showInformationMessage: mocks.info,
    showInputBox: mocks.input,
    showQuickPick: mocks.pick,
    showOpenDialog: mocks.openDialog,
    showTextDocument: mocks.showDocument,
  },
  StatusBarAlignment: { Right: 2 },
}));

// Root test typechecking does not install the extension's separate VS Code typings.
const extensionSource = "../vscode-extension/src/extension.ts";
const { activate } = await import(extensionSource) as { activate: (context: { subscriptions: unknown[] }) => void };

const root = resolve("mock AMC workspace");
const local = resolve(root, "node_modules", ".bin", "amc");
const binary = resolve(root, "AMC CLI; echo danger");
const suite = resolve(root, "suite `a` $(x).yaml");
const fingerprint = "ab".repeat(32);
const sessionId = "session_01";
const approvalId = "apprreq_123";
const workspace = { name: "AMC", uri: { fsPath: root, scheme: "file" } };
const list = {
  ok: true, trustRoot: { anchored: false },
  sessions: { open: [], released: [], interrupted: [], closed: [sessionId], liveLegacy: [] },
};

function reply(value: unknown, code = 0): void {
  mocks.execFile.mockImplementationOnce((_file, _args, _options, done) => {
    done(code === 0 ? null : { code }, JSON.stringify(value), "secret stderr");
  });
}

function run(id: string): Promise<void> {
  const command = mocks.commands.get(id);
  if (!command) throw new Error(`Missing command ${id}`);
  return command();
}

function pickFirst(): void {
  mocks.pick.mockImplementationOnce(async (items: unknown[]) => items[0]);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.commands.clear();
  mocks.editor = undefined;
  mocks.cancel = undefined;
  mocks.workspace.isTrusted = true;
  mocks.workspace.workspaceFolders = [workspace];
  mocks.realpath.mockImplementation(async (path) => path);
  mocks.stat.mockResolvedValue({ isFile: () => true });
  mocks.lstat.mockResolvedValue({ isFile: () => true, size: 1024 });
  mocks.access.mockResolvedValue(undefined);
  mocks.execFile.mockImplementation((_file, _args, _options, done) => done({ code: "ENOENT" }, "", ""));
  mocks.createTerminal.mockReturnValue({ show: vi.fn(), sendText: mocks.sendText });
  activate({ subscriptions: [] });
});

describe("AMC VS Code CLI", () => {
  it("registers a handler for every contributed command", () => {
    const manifest = JSON.parse(readFileSync(new URL("../vscode-extension/package.json", import.meta.url), "utf8")) as {
      contributes: { commands: Array<{ command: string }> };
    };
    expect([...mocks.commands.keys()].sort()).toEqual(manifest.contributes.commands.map(({ command }) => command).sort());
  });
  it("runs no AMC command or terminal in a restricted workspace", async () => {
    mocks.workspace.isTrusted = false;
    expect([...mocks.commands.keys()]).toContain("amc.pendingApprovals");
    for (const command of mocks.commands.values()) await command();
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.realpath).not.toHaveBeenCalled();
    expect(mocks.createTerminal).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("trust"));
  });

  it("resolves the workspace binary and executes a bounded, shell-free JSON harness command", async () => {
    reply({ workspaceDigest: fingerprint, record: { title: "[run](command:do.bad)\u001b\u202e" } });
    await run("amc.showHarness");
    expect(mocks.realpath).toHaveBeenCalledWith(local);
    expect(mocks.execFile).toHaveBeenCalledWith(local, ["harness", "show", "--json"],
      expect.objectContaining({ cwd: root, shell: false, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }), expect.any(Function));
    expect(mocks.append).toHaveBeenCalledWith(expect.stringContaining("[run](command:do.bad)\\u001b\\u202e"));
    expect(mocks.showOutput).toHaveBeenCalled();
  });

  it("resolves an explicit executable or stops, with no PATH fallback", async () => {
    mocks.config.mockReturnValue(binary);
    reply({ ok: true });
    await run("amc.doctor");
    expect(mocks.execFile).toHaveBeenCalledWith(binary, ["doctor", "--json"], expect.any(Object), expect.any(Function));
    expect(mocks.info).toHaveBeenCalledWith("AMC Doctor: all checks passed.");

    mocks.execFile.mockClear();
    mocks.config.mockReturnValue("amc");
    await run("amc.showHarness");
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenLastCalledWith(expect.stringContaining("absolute"));

    mocks.config.mockReturnValue(undefined);
    mocks.realpath.mockRejectedValueOnce(new Error("missing"));
    await run("amc.showHarness");
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenLastCalledWith(expect.stringContaining("AMC CLI"));
  });

  it("lists native session IDs from the lifecycle report and opens an untitled plain-text document", async () => {
    reply(list, 2);
    reply({ sessionId, history: ["[bad](command:bad)\u202e"], spine: [], harness: [] });
    pickFirst();
    await run("amc.openSession");
    expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([
      ["session", "verify", "--allow-unanchored", "--json"], ["session", "show", sessionId, "--json"],
    ]);
    expect(mocks.pick).toHaveBeenCalledWith([{ label: sessionId, description: "closed" }], { placeHolder: "Choose a native AMC session (ledger unanchored)" });
    expect(mocks.openDocument).toHaveBeenCalledWith({
      language: "plaintext", content: expect.stringContaining("[bad](command:bad)\\u202e"),
    });
  });

  it("stops before opening an unverified inventory or an invalid session ID", async () => {
    reply({ ...list, ok: false }, 1);
    await run("amc.openSession");
    reply({ ...list, sessions: { ...list.sessions, closed: ["--help"] } }, 2);
    await run("amc.openSession");
    expect(mocks.execFile).toHaveBeenCalledTimes(2);
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(mocks.openDocument).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledTimes(2);
  });

  it("requires a successful, matching, integrity-checked and anchored verification for the status item", async () => {
    const report = { sessionId, ok: true, integrityOk: true, trustRoot: { anchored: true } };
    for (const [value, code, status] of [
      [report, 0, "$(verified) AMC: Session verified"],
      [{ ...report, trustRoot: { anchored: false } }, 0, "$(warning) AMC: Session not verified"],
      [{ ...report, sessionId: "other" }, 0, "$(warning) AMC: Session not verified"],
      [report, 1, "$(warning) AMC: Session not verified"],
      [{ ...report, integrityOk: false }, 0, "$(warning) AMC: Session not verified"],
    ] as const) {
      reply(list, 2);
      pickFirst();
      mocks.input.mockResolvedValueOnce(fingerprint);
      reply(value, code);
      await run("amc.verifySession");
      expect(mocks.execFile).toHaveBeenLastCalledWith(local,
        ["agent-loop", "verify", sessionId, "--expect-monitor", fingerprint, "--json"], expect.any(Object), expect.any(Function));
      expect(mocks.status.text).toBe(status);
    }
  });

  it("uses the stand-in provider and prints grader outcomes as one plain line each", async () => {
    mocks.openDialog.mockResolvedValueOnce([{ fsPath: suite, scheme: "file" }]);
    reply({ schema: "amc.eval-results/v1", suiteId: "demo", provider: { providerId: "stub" }, tasks: [
      { taskId: "trial", attempts: [
        { attempt: 1, verdict: "fail", graders: [
          { type: "contains", status: "pass", detail: "match" },
          { type: "exact", status: "fail", detail: "other\n<script>\u001b" },
        ] },
        { attempt: 2, verdict: "error", reason: "Unavailable", graders: [] },
      ] },
    ] });
    await run("amc.runSuite");
    expect(mocks.execFile).toHaveBeenCalledWith(local,
      ["eval", "suite", "run", suite, "--provider", "stub", "--json"], expect.any(Object), expect.any(Function));
    expect(mocks.append).toHaveBeenCalledWith(expect.stringContaining("contains: pass — match"));
    expect(mocks.append).toHaveBeenCalledWith(expect.stringContaining("exact: fail — other\\u000a<script>\\u001b"));
    expect(mocks.append).toHaveBeenCalledWith(expect.stringContaining("error — Unavailable"));
  });

  it("rejects non-regular or oversized suite selections before execution", async () => {
    mocks.openDialog.mockResolvedValue([{ fsPath: suite, scheme: "file" }]);
    mocks.lstat.mockResolvedValueOnce({ isFile: () => false, size: 0 });
    await run("amc.runSuite");
    mocks.lstat.mockResolvedValueOnce({ isFile: () => true, size: 4 * 1024 * 1024 + 1 });
    await run("amc.runSuite");
    expect(mocks.error).toHaveBeenCalledTimes(2);
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it("refuses corrupt result shapes and unavailable child process output", async () => {
    mocks.openDialog.mockResolvedValueOnce([{ fsPath: suite, scheme: "file" }]);
    reply({ schema: "amc.eval-results/v1", suiteId: "demo", provider: { providerId: "stub" }, tasks: [{ taskId: "trial", attempts: [] }] });
    await run("amc.runSuite");
    mocks.execFile.mockImplementationOnce((_file, _args, _options, done) => done(null, "\u001b[1;31mnot JSON", "secret stderr"));
    await run("amc.showHarness");
    mocks.execFile.mockImplementationOnce((_file, _args, _options, done) => done({ code: "ENOENT" }, "", "secret stderr"));
    await run("amc.showHarness");
    expect(mocks.showOutput).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledTimes(3);
    expect(mocks.error.mock.calls.flat().join(" ")).not.toContain("secret stderr");
  });

  it("lists pending approvals and puts an unsubmitted, digest-bound decision in the terminal", async () => {
    mocks.input.mockResolvedValueOnce("default");
    reply({ integrity: { valid: true }, requests: [{
      approvalRequestId: approvalId, requestDigestSha256: fingerprint, agentId: "default",
      status: "PENDING", actionClass: "READ_ONLY", riskTier: "low",
    }] });
    pickFirst();
    mocks.info.mockResolvedValueOnce("Open deny command");
    await run("amc.pendingApprovals");
    expect(mocks.execFile.mock.calls.map((call) => call[1])).toEqual([["approvals", "list", "--agent", "default", "--status", "pending", "--json"]]);
    expect(mocks.createTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: root, env: { AMC_EDITOR_CLI: local } }));
    expect(mocks.sendText).toHaveBeenCalledWith(
      expect.stringContaining(`approvals deny --agent default --expect-request-digest ${fingerprint} ${approvalId}`), false);
  });

  it("rechecks workspace trust before opening an approval terminal", async () => {
    mocks.input.mockResolvedValueOnce("default");
    reply({ integrity: { valid: true }, requests: [{
      approvalRequestId: approvalId, requestDigestSha256: fingerprint, agentId: "default",
      status: "PENDING", actionClass: "READ_ONLY", riskTier: "low",
    }] });
    pickFirst();
    mocks.info.mockImplementationOnce(async () => {
      mocks.workspace.isTrusted = false;
      return "Open approve command";
    });
    await run("amc.pendingApprovals");
    expect(mocks.createTerminal).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("trust"));
  });

  it("refuses an approval with a shell-metacharacter ID before opening a terminal", async () => {
    mocks.input.mockResolvedValueOnce("default");
    reply({ integrity: { valid: true }, requests: [{
      approvalRequestId: "x;bad", requestDigestSha256: fingerprint, agentId: "default",
      status: "PENDING", actionClass: "READ_ONLY", riskTier: "low",
    }] });
    pickFirst();
    mocks.info.mockResolvedValueOnce("Open approve command");
    await run("amc.pendingApprovals");
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining("approval"));
    expect(mocks.createTerminal).not.toHaveBeenCalled();
  });
});

describe("asking an AI from VS Code", () => {
  const record = "1f2e3d4c-0000-4000-8000-000000000000";
  const answer = { answer: "It adds.", exitCode: 0, record, ai: "ollama/small", note: null };
  const mark = (from: [number, number], to: [number, number], more: object = {}, path = resolve(root, "src", "app.ts")): void => {
    mocks.editor = { document: { uri: { fsPath: path, scheme: "file" }, isDirty: false, isUntitled: false, getText: () => "the marked words", ...more },
      selection: { start: { line: from[0], character: from[1] }, end: { line: to[0], character: to[1] }, isEmpty: from.join() === to.join() } };
  };
  const page = (): string => mocks.provider.provideTextDocumentContent(mocks.openDocument.mock.calls.at(-1)![0] as { path: string });
  const settings = (values: Record<string, string>): void => { mocks.config.mockImplementation((name: string) => values[name]); };

  it("sends the marked lines by place, the question through the input, and shows the answer beside the file", async () => {
    mark([9, 4], [24, 0]);
    mocks.input.mockResolvedValueOnce("What is this? $(rm -rf x)");
    reply(answer);
    await run("amc.askAboutThis");
    const [file, args, options] = mocks.execFile.mock.calls[0]!;
    expect([file, args]).toEqual([local, ["ask", "--file", `${join("src", "app.ts")}:10-24`, "--json"]]);
    expect(options).toMatchObject({ cwd: root, shell: false, timeout: 3_600_000 });
    expect(mocks.sent).toHaveBeenCalledWith("What is this? $(rm -rf x)");
    expect(JSON.stringify([args, options])).not.toMatch(/rm -rf|marked words/);
    expect(page()).toBe(`About ${join("src", "app.ts")}, lines 10 to 24\nYou: What is this? $(rm -rf x)\n\nIt adds.\n\nollama/small wrote this. Record ${record}. To check it, press "AMC: Verify session" at the bottom of the window.`);
    expect(mocks.showDocument).toHaveBeenCalledWith(undefined, { viewColumn: -2, preserveFocus: true, preview: false });
  });

  it("names one line, or the whole file when nothing is marked", async () => {
    mocks.input.mockResolvedValue("Why?");
    for (const [from, to, sent] of [[[4, 0], [4, 7], ":5"], [[4, 0], [4, 0], ""]] as const) {
      mark([...from], [...to]);
      reply(answer);
      await run("amc.askAboutThis");
      expect(mocks.execFile.mock.calls.at(-1)![1]).toContain(`${join("src", "app.ts")}${sent}`);
    }
  });

  it("asks nothing about a file that is not saved, not in the folder or not there", async () => {
    await run("amc.askAboutThis");
    expect(mocks.error).toHaveBeenLastCalledWith("Open a file and mark the lines that you want to ask about.");
    mark([0, 0], [1, 1], { isDirty: true });
    await run("amc.askAboutThis");
    expect(mocks.error).toHaveBeenLastCalledWith("Save the file first. AMC reads what is on the disk.");
    mark([0, 0], [1, 1], {}, resolve("elsewhere", "app.ts"));
    await run("amc.askAboutThis");
    expect(mocks.error).toHaveBeenLastCalledWith(expect.stringContaining("not in the open folder"));
    expect(mocks.input).not.toHaveBeenCalled();
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it("shows a refusal of AMC in its own words, and where the AI is named in VS Code", async () => {
    mocks.input.mockResolvedValue("Why?");
    reply({ answer: null, exitCode: 1, record: null, refusal: "Not attached: .env:1-2: the file names an environment or credential file." }, 1);
    await run("amc.ask");
    expect(mocks.error).toHaveBeenLastCalledWith("Not attached: .env:1-2: the file names an environment or credential file.");
    reply({ answer: null, exitCode: 1, record: null, refusal: "AMC does not know which AI to ask. Name one, for example: amc ask --ai ollama/llama3.2" }, 1);
    await run("amc.ask");
    expect(mocks.error).toHaveBeenLastCalledWith(expect.stringMatching(/In VS Code, name the AI in the setting amc\.ai\.$/));
    reply({ answer: "", exitCode: 1, record, note: "The AI did not finish this answer. AMC could not reach the AI." }, 1);
    await run("amc.ask");
    expect(mocks.error).toHaveBeenLastCalledWith("The AI did not finish this answer. AMC could not reach the AI.");
    expect(mocks.openDocument).not.toHaveBeenCalled();
  });

  it("shows an answer that stops early together with the reason, and keeps every sign as text", async () => {
    mocks.input.mockResolvedValue("Why?");
    reply({ ...answer, answer: "[run](command:bad)<script>\u001b[2J\n\tcode", exitCode: 4, note: "The answer reached a limit and stops there." }, 4);
    await run("amc.ask");
    expect(page()).toContain("[run](command:bad)<script>\\u001b[2J\n\tcode\n\nThe answer reached a limit and stops there.");
  });

  it("takes the AI and the file with the passphrase from the settings, and only a full path", async () => {
    mocks.input.mockResolvedValue("Why?");
    const secret = resolve("private", "passphrase.txt");
    settings({ ai: "ollama/small", passphraseFile: secret });
    reply(answer);
    await run("amc.ask");
    expect(mocks.execFile.mock.calls[0]![1]).toEqual(["ask", "--ai", "ollama/small", "--json"]);
    expect(mocks.execFile.mock.calls[0]![2]).toMatchObject({ env: { AMC_VAULT_PASSPHRASE_FILE: secret } });
    settings({ passphraseFile: "passphrase.txt" });
    await run("amc.ask");
    expect(mocks.error).toHaveBeenLastCalledWith(expect.stringContaining("full path"));
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
    const { properties } = (JSON.parse(readFileSync(new URL("../vscode-extension/package.json", import.meta.url), "utf8")) as { contributes: { configuration: { properties: Record<string, { scope: string }> } } }).contributes.configuration;
    // A project must not choose where questions go or which file is read.
    expect(Object.values(properties).map(({ scope }) => scope)).toEqual(["machine", "machine", "machine"]);
  });

  it("an empty question asks nothing, and Cancel stops AMC without an error", async () => {
    mocks.input.mockResolvedValueOnce("  ");
    await run("amc.ask");
    expect(mocks.execFile).not.toHaveBeenCalled();
    mocks.input.mockResolvedValueOnce("Why?");
    mocks.execFile.mockImplementationOnce((_file, _args, options, done) => {
      (options as { signal: AbortSignal }).signal.addEventListener("abort", () => { done({ code: "ABORT_ERR" }, "", ""); });
    });
    const asked = run("amc.ask");
    await vi.waitFor(() => { expect(mocks.cancel).toBeDefined(); });
    mocks.cancel!();
    await asked;
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.openDocument).not.toHaveBeenCalled();
  });

  it("the program that VS Code loads is made from these sources", () => {
    for (const name of ["ask", "extension"]) {
      const source = readFileSync(new URL(`../vscode-extension/src/${name}.ts`, import.meta.url), "utf8");
      const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, sourceMap: true, strict: true }, fileName: `${name}.ts` });
      expect(readFileSync(new URL(`../vscode-extension/out/${name}.js`, import.meta.url), "utf8")).toBe(outputText);
    }
  });
});
