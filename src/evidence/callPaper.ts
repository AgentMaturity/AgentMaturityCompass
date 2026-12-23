import { z } from "zod";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";

type Paper = { kind: "message"; to: string; subject: string; text: string }
  | { kind: "file"; path: string; text: string }
  | { kind: "change"; path: string; removed: string[]; added: string[] }
  | { kind: "command"; line: string; folder: string }
  | { kind: "web"; method: string; address: string; text: string };
type Preview = { complete: boolean; lines: readonly string[] };
const field = z.string().min(1).max(400).refine(visibleApprovalName);
const body = z.string().refine(value => visibleApprovalName(value.replaceAll("\n", "")));
const message = z.strictObject({ to: field.regex(/^[^,;\s]+$/), subject: field, text: body });
const command = z.strictObject({ command: field, workdir: field.optional() });
const web = z.strictObject({ method: field.regex(/^[A-Z]+$/), address: field.url().regex(/^https?:\/\//), text: body });
const edit = z.strictObject({ find: body, replace: body, replaceAll: z.boolean().optional() });
const file = z.strictObject({ path: field, content: body });
const change = z.union([edit.extend({ path: field }), z.strictObject({ path: field, edits: z.array(edit).min(1) })]);

function shortened(text: string): string {
  const chars = Array.from(text);
  return chars.length <= 4000 ? text : chars.slice(0, 4000).join("") + " … (" + (chars.length - 4000) + " more characters not shown)";
}

/** Rename only unambiguous fields. An alias beside its canonical field must never overwrite it. */
function aliases(row: Record<string, unknown>, names: Record<string, string>): Record<string, unknown> | undefined {
  const renamed = Object.entries(row).map(([key, value]) => [Object.hasOwn(names, key) ? names[key]! : key, value] as const);
  const result = Object.fromEntries(renamed);
  return Object.keys(result).length === renamed.length ? result : undefined;
}

function one(tool: string, row: Record<string, unknown>, shown: Preview): Paper | undefined {
  if (["send_email", "email.send", "mail.send", "send_message", "message.send", "post_message"].includes(tool)) {
    const result = message.safeParse(aliases(row, { recipient: "to", address: "to", title: "subject", body: "text", message: "text", content: "text" }));
    if (result.success) return { kind: "message", ...result.data, text: shortened(result.data.text) };
  }
  if (["bash", "shell", "run_command"].includes(tool)) {
    const result = command.safeParse(aliases(row, { line: "command", cwd: "workdir", folder: "workdir" }));
    if (result.success && (result.data.workdir || tool === "bash")) return { kind: "command", line: result.data.command, folder: result.data.workdir ?? "." };
  }
  if (["web_fetch", "http_request", "http.request"].includes(tool)) {
    const input = aliases(row, { url: "address", body: "text" });
    const result = web.safeParse({ ...(tool === "web_fetch" ? { method: "GET" } : {}), text: "", ...input });
    if (result.success) return { kind: "web", ...result.data, text: shortened(result.data.text) };
  }
  if (tool === "fs.write" || tool === "fs.edit") {
    const result = (tool === "fs.write" ? file : change).safeParse(row);
    if (!result.success) return;
    const { path } = result.data;
    if ("content" in result.data && shown.lines[0] === "New file: " + path)
      return { kind: "file", path, text: shortened(result.data.content) };
    // Only use the already reviewed diff. Reopening the file could show a different change.
    if (!shown.complete || shown.lines[0] !== "Change to: " + path || shown.lines[1] !== "--- a/" + path || shown.lines[2] !== "+++ b/" + path) return;
    const diff = shown.lines.slice(3);
    if (diff.some(line => line.startsWith("\\")) || !diff.some(line => line.startsWith("@@ "))) return;
    const lines = (prefix: string) => diff.filter(line => line.startsWith(prefix)).map(line => line.slice(1));
    return { kind: "change", path, removed: lines("-"), added: lines("+") };
  }
  return;
}

/** Call only after binding and secret checks. The lines stay authoritative, including for a shortened paper. */
export function callPaper(tool: string, raw: string, shown: Preview): Paper | Paper[] | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    // Reject duplicate JSON keys, alternate encodings and unknown fields instead of losing part of a call.
    if (JSON.stringify(value) !== raw.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part.startsWith('"') ? part : "")) return;
    const record = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z_]*$/), z.unknown());
    const args = record.parse(value);
    const keys = Object.keys(args);
    const key = keys.length === 1 ? keys[0] : undefined;
    const batch = key && ["messages", "commands", "requests", "files"].includes(key) ? key : undefined;
    const rows = batch ? z.array(record).min(1).max(50).parse(args[batch]) : [args];
    const papers: Paper[] = [];
    for (const row of rows) {
      const paper = one(tool, row, shown);
      if (!paper || (batch && (batch !== (paper.kind === "web" ? "requests" : paper.kind + "s") || tool.startsWith("fs.")))) return;
      if (Object.values(paper).flat().some(value => secretRegions(value).length)) return;
      papers.push(paper);
    }
    return papers.length === 1 ? papers[0] : papers;
  } catch { return; }
}
