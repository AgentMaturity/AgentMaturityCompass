import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { answerPages, ask, markedLines } from "./ask";

interface Cli {
  readonly cwd: string;
  readonly executable: string;
}

interface JsonReply {
  readonly data: unknown;
  readonly code: number;
}

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const SUITE_TIMEOUT_MS = 15 * 60_000;
const SHA256 = /^[a-f\d]{64}$/i;
const ID = /^\w[\w.-]{0,127}$/;
const CONTROLS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function plainText(value: string): string {
  return value.replace(CONTROLS, (character) => character.split("").map((unit) =>
    `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
}

/** Some languages and joined signs need the two joiners inside a word. The marks that turn the direction of a text stay visible. */
const answerText = (value: string): string => value.split(/([\u200c\u200d])/).map((part, at) => at % 2 === 1 ? part : plainText(part)).join("");

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2).split("\n").map(plainText).join("\n");
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

function requireTrust(): void {
  if (!vscode.workspace.isTrusted) throw new Error("AMC requires workspace trust. Review the folder before trusting it.");
}

async function workspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  requireTrust();
  const folders = vscode.workspace.workspaceFolders?.filter(({ uri }) => uri.scheme === "file") ?? [];
  if (folders.length === 0) throw new Error("Open a local workspace folder to use AMC.");
  if (folders.length === 1) return folders[0];
  const choices = folders.map((folder) => ({
    label: plainText(folder.name).replace(/\$\(/g, "\\$("),
    description: plainText(folder.uri.fsPath),
    folder,
  }));
  return (await vscode.window.showQuickPick(choices, { placeHolder: "Choose the AMC workspace" }))?.folder;
}

async function resolveCli(folder: vscode.WorkspaceFolder): Promise<Cli> {
  requireTrust();
  const cwd = folder.uri.fsPath;
  const configuredPath = vscode.workspace.getConfiguration("amc").get<string>("cliPath");
  if (configuredPath !== undefined && (typeof configuredPath !== "string" || (configuredPath !== "" && !isAbsolute(configuredPath)))) {
    throw new Error("Set amc.cliPath to an absolute AMC executable path.");
  }
  try {
    const executable = await realpath(configuredPath || join(cwd, "node_modules", ".bin", "amc"));
    if (!(await stat(executable)).isFile()) throw new Error("Expected an executable file.");
    await access(executable, constants.X_OK);
    return { cwd, executable };
  } catch {
    throw new Error("AMC CLI unavailable. Install AMC in this workspace or set amc.cliPath to an absolute executable path.");
  }
}

function runJson(cli: Cli, args: string[], options: { allow?: number[]; timeout?: number; format?: string[]; input?: string;
  env?: Record<string, string>; signal?: AbortSignal } = {}): Promise<JsonReply> {
  requireTrust();
  return new Promise((resolve, reject) => {
    const child = execFile(cli.executable, [...args, ...(options.format ?? ["--json"])], {
      cwd: cli.cwd, shell: false, windowsHide: true, timeout: options.timeout ?? TIMEOUT_MS,
      encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, env: { ...process.env, FORCE_COLOR: "0", ...options.env }, signal: options.signal,
    }, (error, stdout) => {
      const code = error ? error.code : 0;
      if (typeof code !== "number" || (code !== 0 && !options.allow?.includes(code))) {
        reject(new Error("AMC could not complete the command. Check the workspace and CLI in your terminal."));
        return;
      }
      try {
        resolve({ data: JSON.parse(stdout), code });
      } catch {
        reject(new Error("AMC returned invalid JSON. Check that the configured CLI supports this command."));
      }
    });
    // An input that stays open would make AMC wait for more. A program that is gone already takes nothing.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  });
}

function showOutput(channel: vscode.OutputChannel, text: string): void {
  channel.clear();
  channel.appendLine(text);
  channel.show(true);
}

async function chooseSession(cli: Cli): Promise<string | undefined> {
  // The sessions list command's JSON only contains observability sessions. The signed ledger's
  // lifecycle report contains native session IDs. Exit 2 permits an inventory view only.
  const { data, code } = await runJson(cli, ["session", "verify", "--allow-unanchored"], { allow: [2] });
  const report = object(data);
  const sessions = object(report.sessions);
  const states = ["open", "released", "interrupted", "closed"];
  if (report.ok !== true || object(report.trustRoot).anchored !== (code === 0)) {
    throw new Error("AMC could not read the native session inventory.");
  }
  const choices = states.flatMap((state) => {
    const ids = sessions[state];
    if (!Array.isArray(ids) || !ids.every(validId)) throw new Error("AMC returned an invalid native session inventory.");
    return ids.map((id) => ({ label: id, description: state }));
  });
  if (choices.length === 0) {
    void vscode.window.showInformationMessage("No native AMC sessions found.");
    return undefined;
  }
  const placeHolder = code === 2 ? "Choose a native AMC session (ledger unanchored)" : "Choose a native AMC session";
  return (await vscode.window.showQuickPick(choices, { placeHolder }))?.label;
}

async function openSession(cli: Cli): Promise<void> {
  const sessionId = await chooseSession(cli);
  if (!sessionId) return;
  const { data } = await runJson(cli, ["session", "show", sessionId]);
  if (object(data).sessionId !== sessionId) throw new Error("AMC returned a different session than requested.");
  const document = await vscode.workspace.openTextDocument({ language: "plaintext", content: jsonText(data) });
  await vscode.window.showTextDocument(document, { preview: true });
}

async function verifySession(cli: Cli, output: vscode.OutputChannel, status: vscode.StatusBarItem): Promise<void> {
  status.text = "$(shield) AMC: Verify session";
  const sessionId = await chooseSession(cli);
  if (!sessionId) return;
  const fingerprint = await vscode.window.showInputBox({
    title: "Monitor fingerprint",
    prompt: "Use a SHA-256 fingerprint recorded outside this workspace, or leave blank to use your existing AMC trust configuration.",
    validateInput: (value) => value.trim() === "" || SHA256.test(value.trim()) ? undefined : "Enter 64 hexadecimal characters.",
  });
  if (fingerprint === undefined) return;
  const pin = fingerprint.trim();
  if (pin && !SHA256.test(pin)) throw new Error("The monitor fingerprint must be 64 hexadecimal characters.");
  status.text = "$(warning) AMC: Session not verified";
  const args = ["agent-loop", "verify", sessionId, ...(pin ? ["--expect-monitor", pin] : [])];
  const { data, code } = await runJson(cli, args, { allow: [1, 2] });
  const report = object(data);
  if (code === 0 && report.sessionId === sessionId && report.ok === true
      && report.integrityOk === true && object(report.trustRoot).anchored === true) {
    status.text = "$(verified) AMC: Session verified";
  }
  showOutput(output, jsonText(data));
}

function listField(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`AMC suite result is missing ${field}.`);
  return value;
}

function isVerdict(value: unknown): value is "pass" | "fail" | "error" {
  return value === "pass" || value === "fail" || value === "error";
}

function renderGrader(value: unknown): string {
  const { type, status, detail } = object(value);
  if (typeof type !== "string" || !isVerdict(status) || typeof detail !== "string") {
    throw new Error("AMC returned an invalid suite criterion.");
  }
  return plainText(`    ${type}: ${status} — ${detail}`);
}

function suiteText(data: unknown): string {
  const { schema, suiteId, tasks, provider } = object(data);
  if (schema !== "amc.eval-results/v1" || typeof suiteId !== "string" || object(provider).providerId !== "stub") {
    throw new Error("AMC returned an unrecognized stand-in suite result.");
  }
  const lines = [plainText(`Suite: ${suiteId}`), "Provider: stand-in model (stub)"];
  for (const rawTask of listField(tasks, "tasks")) {
    const { taskId, attempts } = object(rawTask);
    if (typeof taskId !== "string") throw new Error("AMC returned an invalid suite task.");
    lines.push(plainText(taskId));
    for (const rawAttempt of listField(attempts, "attempts")) {
      const { attempt, verdict, reason, graders } = object(rawAttempt);
      if (typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1
          || !isVerdict(verdict) || !Array.isArray(graders)) {
        throw new Error("AMC returned an invalid suite attempt.");
      }
      lines.push(plainText(`  Attempt ${attempt}: ${verdict}${typeof reason === "string" ? ` — ${reason}` : ""}`));
      if (graders.length === 0) lines.push("    No criterion result recorded");
      lines.push(...graders.map(renderGrader));
    }
  }
  return lines.join("\n");
}

async function runSuite(cli: Cli, folder: vscode.WorkspaceFolder, output: vscode.OutputChannel): Promise<void> {
  const selected = (await vscode.window.showOpenDialog({
    defaultUri: folder.uri, canSelectMany: false, filters: { "AMC suite": ["yaml", "yml"] }, openLabel: "Run suite",
  }))?.[0];
  if (!selected) return;
  if (selected.scheme !== "file") throw new Error("Choose a local AMC suite file.");
  const suite = await lstat(selected.fsPath);
  if (!suite.isFile() || suite.size > MAX_OUTPUT_BYTES) throw new Error("Choose a regular AMC suite file of at most 4 MiB.");
  const { data } = await runJson(cli, ["eval", "suite", "run", await realpath(selected.fsPath), "--provider", "stub"], { timeout: SUITE_TIMEOUT_MS });
  showOutput(output, suiteText(data));
}

function terminalDraft(cli: Cli, command: string): void {
  requireTrust();
  const windows = process.platform === "win32";
  // A fixed shell command reads the absolute executable from the terminal environment.
  // sendText(..., false) leaves it editable and gives the decision to the operator.
  const terminal = vscode.window.createTerminal({
    name: "AMC", cwd: cli.cwd, env: { AMC_EDITOR_CLI: cli.executable },
    shellPath: windows
      ? join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : "/bin/sh",
    shellArgs: windows ? ["-NoProfile"] : ["-i"],
  });
  terminal.show();
  const executable = windows ? "& $env:AMC_EDITOR_CLI" : '"$AMC_EDITOR_CLI"';
  terminal.sendText(`${executable} ${command}`, false);
}

/** Text of an AI in a list: no control characters, and no "$(name)" that VS Code would draw as a picture. */
const shownText = (value: string): string => plainText(value).replace(/\$\(/g, "\\$(");

function approvalChoices(data: unknown, agent: string) {
  const report = object(data);
  const kinds = object(report.kinds);
  if (object(report.integrity).valid !== true || !Array.isArray(report.requests)) {
    throw new Error("AMC returned an invalid approval inventory.");
  }
  return report.requests.map((value: unknown) => {
    const { approvalRequestId, requestDigestSha256, agentId, status, actionClass, riskTier } = object(value);
    if (!validId(approvalRequestId) || typeof requestDigestSha256 !== "string" || !SHA256.test(requestDigestSha256)
        || agentId !== agent || status !== "PENDING" || typeof actionClass !== "string" || typeof riskTier !== "string") {
      throw new Error("AMC returned an invalid pending approval.");
    }
    // An AMC from before these words sends none. Then the number and the kind of action stand here as before.
    const kind = kinds[approvalRequestId];
    if (typeof kind !== "string" || kind === "") return { label: approvalRequestId, description: shownText(`${actionClass} · ${riskTier}`) };
    const { createdTs } = object(value);
    return { label: shownText(kind), description: typeof createdTs === "number" ? `asked at ${new Date(createdTs).toLocaleTimeString()}` : "" };
  });
}

async function pendingApprovals(cli: Cli): Promise<void> {
  const agent = await vscode.window.showInputBox({ title: "Approval inbox agent", value: "default" });
  if (agent === undefined) return;
  if (!validId(agent)) throw new Error("Enter a valid AMC agent ID.");
  const { data } = await runJson(cli, ["approvals", "list", "--agent", agent, "--status", "pending"]);
  const choices = approvalChoices(data, agent);
  if (choices.length === 0) {
    void vscode.window.showInformationMessage("No pending AMC approvals.");
    return;
  }
  const selected = await vscode.window.showQuickPick(choices, { placeHolder: "Choose a question to answer in the terminal" });
  // `amc approvals` shows each question whole and takes the answer. This list answers nothing.
  if (selected) terminalDraft(cli, "approvals");
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("AMC");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.text = "$(shield) AMC: Verify session";
  status.tooltip = "Verify a native AMC session";
  status.command = "amc.verifySession";
  status.show();
  const answers = answerPages(answerText);
  context.subscriptions.push(output, status, answers.provider);

  function command(id: string, action: (cli: Cli, folder: vscode.WorkspaceFolder) => unknown): void {
    register(id, async () => {
      const folder = await workspaceFolder();
      if (folder) await action(await resolveCli(folder), folder);
    });
  }

  function register(id: string, action: () => Promise<void>): void {
    context.subscriptions.push(vscode.commands.registerCommand(id, async () => {
      try {
        await action();
      } catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? plainText(error.message) : "The AMC command failed.");
      }
    }));
  }

  command("amc.ask", (cli) => ask(cli, null, runJson, answers.show));
  register("amc.askAboutThis", async () => {
    requireTrust();
    const { folder, marked } = markedLines();
    await ask(await resolveCli(folder), marked, runJson, answers.show);
  });
  command("amc.showHarness", async (cli) => showOutput(output, jsonText((await runJson(cli, ["harness", "show"])).data)));
  command("amc.openSession", openSession);
  command("amc.verifySession", (cli) => verifySession(cli, output, status));
  command("amc.runSuite", (cli, folder) => runSuite(cli, folder, output));
  command("amc.pendingApprovals", pendingApprovals);
  command("amc.quickscore", (cli) => terminalDraft(cli, "quickscore --rapid"));
  command("amc.lint", async (cli) => showOutput(output, jsonText((await runJson(cli, ["lint"], { allow: [1], format: ["--format", "json"] })).data)));
  command("amc.doctor", async (cli) => {
    const { data, code } = await runJson(cli, ["doctor"], { allow: [1] });
    showOutput(output, jsonText(data));
    if (code === 0 && object(data).ok === true) void vscode.window.showInformationMessage("AMC Doctor: all checks passed.");
  });
  command("amc.dashboard", (cli) => terminalDraft(cli, "dashboard open"));
}
