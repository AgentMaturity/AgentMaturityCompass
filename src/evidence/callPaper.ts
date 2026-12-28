import { z } from "zod";
import { NOT_READ } from "../setup/nativeApprovalPreview.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { nameInFolder, nameInWords } from "../toolhub/copyPlaces.js";

type Paper = { kind: "message"; to: string; subject: string; text: string }
  | { kind: "file"; path: string; text: string }
  | { kind: "change"; path: string; removed: string[]; added: string[] }
  | { kind: "command"; line: string; folder: string; said?: string; stopsAfterMs?: number }
  | { kind: "web"; method: string; address: string; text: string; reads?: string };
type Preview = { complete: boolean; lines: readonly string[] };
const field = z.string().min(1).max(400).refine(visibleApprovalName);
const body = z.string().refine(value => visibleApprovalName(value.replaceAll("\n", "")));
const message = z.strictObject({ to: field.regex(/^[^,;\s]+$/), subject: field, text: body });
const command = z.strictObject({ command: body.min(1).max(8_000), workdir: field.optional(), description: field.optional(), timeoutMs: z.number().int().positive().optional() });
/** What the tool takes beside the address. It changes how AMC reads the answer and sends nothing. */
const webRead = z.strictObject({ url: z.unknown(), maxBytes: z.number().int().optional(), format: z.enum(["markdown", "text", "html"]).optional() });
const readWords = ({ format, maxBytes }: { format?: string; maxBytes?: number }): string => "AMC reads this page" + (format === undefined ? "" : " as " + format)
  + (maxBytes === undefined ? "" : ", " + maxBytes + " bytes at most") + ". Nothing but the address is sent.";
const web = z.strictObject({ method: field.regex(/^[A-Z]+$/), address: z.string().max(4096).refine(visibleApprovalName).pipe(z.url().regex(/^https?:\/\//)), text: body });
const edit = z.strictObject({ find: body, replace: body, replaceAll: z.boolean().optional() });
const file = z.strictObject({ path: field, content: body });
const change = z.union([edit.extend({ path: field }), z.strictObject({ path: field, edits: z.array(edit).min(1) })]);

function shortened(text: string): string {
  const chars = Array.from(text);
  return chars.length <= 4000 ? text : chars.slice(0, 4000).join("") + " … (" + (chars.length - 4000) + " more characters not shown)";
}

/** The address as it is written must name the host that is asked: no user part, and no letters another host shows as. */
function plainAddress(address: string): boolean {
  const { origin, username, password } = new URL(address);
  return !username && !password && address.startsWith(origin) && /^(?:$|[/?#])/.test(address.slice(origin.length));
}

/** Rename only unambiguous fields. An alias beside its canonical field must never overwrite it. */
function aliases(row: Record<string, unknown>, names: Record<string, string>): Record<string, unknown> | undefined {
  const renamed = Object.entries(row).map(([key, value]) => [Object.hasOwn(names, key) ? names[key]! : key, value] as const);
  const result = Object.fromEntries(renamed);
  return Object.keys(result).length === renamed.length ? result : undefined;
}

function one(tool: string, row: Record<string, unknown>, shown: Preview): Paper | undefined {
  // Lines that hold the whole call beside a cut paper would make a call shown in full look unread.
  const text = (value: string): string => shown.complete ? value : shortened(value);
  if (["send_email", "email.send", "mail.send", "send_message", "message.send", "post_message"].includes(tool)) {
    const result = message.safeParse(aliases(row, { recipient: "to", address: "to", title: "subject", body: "text", message: "text", content: "text" }));
    if (result.success) return { kind: "message", ...result.data, text: text(result.data.text) };
  }
  // A warning in the lines has no place on this paper, and neither has the time of a command that runs on.
  if (["bash", "shell", "run_command"].includes(tool) && !shown.lines.some(line => line.startsWith(NOT_READ) || line.startsWith("Runs on in the background"))) {
    const result = command.safeParse(aliases(row, { line: "command", cwd: "workdir", folder: "workdir" }));
    if (result.success && (result.data.workdir || tool === "bash")) {
      const { command: line, workdir, description: said, timeoutMs } = result.data;
      return { kind: "command", line, folder: workdir ?? ".", ...(said === undefined ? {} : { said }), ...(timeoutMs === undefined ? {} : { stopsAfterMs: timeoutMs }) };
    }
  }
  if (["web_fetch", "http_request", "http.request"].includes(tool)) {
    // web_fetch only reads an address. A method or a text in its call would not be sent.
    const read = tool === "web_fetch" ? webRead.safeParse(row) : null;
    const input = read ? read.success && { method: "GET", address: row.url } : aliases(row, { url: "address", body: "text" });
    const result = web.safeParse({ text: "", ...input });
    if (result.success && plainAddress(result.data.address)) return { kind: "web", ...result.data, text: text(result.data.text), ...(read?.success ? { reads: readWords(read.data) } : {}) };
  }
  if (tool === "fs.write" || tool === "fs.edit") {
    const result = (tool === "fs.write" ? file : change).safeParse(row);
    if (!result.success) return;
    // The lines name a file in a copy as a person reads it, and so does the paper.
    const from = nameInFolder(result.data.path) ?? result.data.path, path = nameInWords(result.data.path);
    if ("content" in result.data && shown.lines[0] === "New file: " + path)
      return { kind: "file", path, text: text(result.data.content) };
    // Only use the already reviewed diff. Reopening the file could show a different change.
    if (!shown.complete || shown.lines[0] !== "Change to: " + path || shown.lines[1] !== "--- a/" + from || shown.lines[2] !== "+++ b/" + from) return;
    const diff = shown.lines.slice(3);
    if (diff.some(line => line.startsWith("\\")) || !diff.some(line => line.startsWith("@@ "))) return;
    const lines = (prefix: string) => diff.filter(line => line.startsWith(prefix)).map(line => line.slice(1));
    const removed = lines("-"), added = lines("+");
    // The lines show a tab as spaces. A change that then looks like none stays with the lines.
    if (removed.join("\n") === added.join("\n")) return;
    return { kind: "change", path, removed, added };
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
      if (Object.values(paper).flat().some(value => secretRegions(String(value)).length)) return;
      papers.push(paper);
    }
    return papers.length === 1 ? papers[0] : papers;
  } catch { return; }
}
