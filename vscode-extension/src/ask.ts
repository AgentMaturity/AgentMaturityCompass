import { isAbsolute, relative, sep } from "node:path";
import * as vscode from "vscode";

export interface AskCli { readonly cwd: string; readonly executable: string }
export type RunJson = (cli: AskCli, args: string[], options: {
  allow?: number[]; timeout?: number; input?: string; env?: Record<string, string>; signal?: AbortSignal;
}) => Promise<{ readonly data: unknown; readonly code: number }>;

/** `amc ask --json` ends with 1 for a refusal, 3 stopped, 4 at a limit, 5 by a rule and 6 with an unfinished step. */
const ENDS_WITH_WORDS = [1, 3, 4, 5, 6];
/** A long answer takes its time. The person can stop it in the notice. */
const TIMEOUT_MS = 60 * 60_000;
const SCHEME = "amc-answer";

/** The marked lines, by place: AMC reads them from the disk, under the rules of `amc ask --file`. */
export interface Marked { readonly name: string; readonly lines: string | null }

/** The folder of the marked file, and which lines are marked. Nothing marked means the whole file. */
export function markedLines(): { readonly folder: vscode.WorkspaceFolder; readonly marked: Marked } {
  const editor = vscode.window.activeTextEditor;
  if (!editor) throw new Error("Open a file and mark the lines that you want to ask about.");
  const { document, selection } = editor;
  if (document.isDirty || document.isUntitled) throw new Error("Save the file first. AMC reads what is on the disk.");
  const folder = document.uri.scheme === "file" ? vscode.workspace.getWorkspaceFolder(document.uri) : undefined;
  const inside = folder && relative(folder.uri.fsPath, document.uri.fsPath);
  if (!folder || !inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error("This file is not in the open folder. AMC only sends files of the folder that it works in.");
  }
  if (selection.isEmpty) return { folder, marked: { name: inside, lines: null } };
  // A mark that ends before the first letter of a line does not hold that line.
  const last = selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line : selection.end.line + 1;
  const first = selection.start.line + 1;
  return { folder, marked: { name: inside, lines: first === last ? String(first) : `${first}-${last}` } };
}

function setting(name: string): string {
  const value = vscode.workspace.getConfiguration("amc").get<string>(name);
  return typeof value === "string" ? value.trim() : "";
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Answers are shown as plain text in a page that nobody can change. They leave with the window. */
export function answerPages(plain: (value: string) => string): { readonly provider: vscode.Disposable; show(lines: string[]): Promise<void> } {
  const pages = new Map<string, string>();
  return {
    provider: vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: (uri) => pages.get(uri.path) ?? "This answer is no longer here. Its record is: AMC: List and Open Sessions." }),
    async show(lines) {
      const page = `Answer ${pages.size + 1}.amc-answer`;
      pages.set(page, lines.join("\n").split(/\r?\n/).map((line) => line.split("\t").map(plain).join("\t")).join("\n"));
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(`${SCHEME}:${encodeURIComponent(page)}`));
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
    },
  };
}

export async function ask(cli: AskCli, marked: Marked | null, run: RunJson, show: (lines: string[]) => Promise<void>): Promise<void> {
  const file = setting("passphraseFile"), ai = setting("ai");
  if (file && !isAbsolute(file)) throw new Error("Set amc.passphraseFile to the full path of the file that holds the passphrase.");
  const about = marked === null ? null : marked.lines === null ? `${marked.name}, the whole file`
    : `${marked.name}, ${marked.lines.includes("-") ? `lines ${marked.lines.replace("-", " to ")}` : `line ${marked.lines}`}`;
  const question = (await vscode.window.showInputBox({
    title: about === null ? "Ask AMC" : `Ask AMC about ${about}`,
    prompt: about === null ? "AMC sends your question to your AI." : "AMC sends your question and these lines to your AI.",
    placeHolder: about === null ? "Your question" : "What does this do?", ignoreFocusOut: true,
  }))?.trim();
  if (!question) return;
  const args = ["ask", ...(ai ? ["--ai", ai] : []), ...(marked === null ? [] : ["--file", marked.lines === null ? marked.name : `${marked.name}:${marked.lines}`])];
  const stop = new AbortController();
  let reply: Awaited<ReturnType<RunJson>>;
  try {
    reply = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "AMC asks your AI.", cancellable: true }, (_progress, token) => {
      token.onCancellationRequested(() => { stop.abort(); });
      return run(cli, args, { allow: ENDS_WITH_WORDS, timeout: TIMEOUT_MS, input: question, signal: stop.signal, ...(file ? { env: { AMC_VAULT_PASSPHRASE_FILE: file } } : {}) });
    });
  } catch (error) {
    if (stop.signal.aborted) return;
    throw error;
  }
  const { answer, refusal, record, note, ai: by } = Object(reply.data) as Record<string, unknown>;
  const words = text(answer), why = text(refusal), number = text(record);
  if (words === null) {
    const reason = why ?? text(note) ?? "AMC gave no answer.";
    throw new Error(/--ai\b/.test(reason) ? `${reason} In VS Code, name the AI in the setting amc.ai.` : reason);
  }
  await show([...(about === null ? [] : [`About ${about}`]), `You: ${question}`, "", words, "",
    ...(text(note) === null ? [] : [text(note)!]),
    ...(number === null ? [] : [`${text(by) ?? "The AI"} wrote this. Record ${number}. To check it, press "AMC: Verify session" at the bottom of the window.`])]);
}
