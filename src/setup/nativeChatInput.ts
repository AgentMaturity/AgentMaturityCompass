import { FINE_NAMES } from "../llm/fineValues.js";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { joinStops } from "../agent/runLimits.js";
import { fileTypeForFilename, nativeImageMediaType, PDF_MEDIA_TYPE } from "../attachments/nativeImageInput.js";
import { isOffice, OFFICE_MOST_BYTES, officeWords } from "../attachments/officeFile.js";
import { askedLines, takeLines } from "../cli/ask/fileLines.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { keptAwayByHooks } from "../extensions/keptAway.js";
import { chatServersSchema, type ChatServers } from "../mcp/mcpForChat.js";
import { canonicalImportRefusal, OUTSIDE, refusedPathDetail } from "../prompt/context/instructionImports.js";
import { attachedText } from "../documents/pdfsAtTerminal.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { openFolderAround } from "../tools/builtin/folderReadTool.js";
import { closedFolder } from "../toolhub/openFolders.js";
import { FILE_NAMES, namesIn } from "./nativeChatFiles.js";

const MAX_FILE_BYTES = 100 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024;
/** So much of a file is read to find the lines that somebody asked for. */
const MAX_SEARCHED_BYTES = 32 * 1024 * 1024;
const MAX_NAMES = 500;

export interface AttachedPrompt {
  readonly prompt: string;
  /** One line per @file: attached, or why not. */
  readonly notes: readonly string[];
  /** The lines of those `named` files that did not go along. */
  readonly refused: readonly string[];
  /** The pictures and PDFs among them, by their whole path. They go along as they are, not as text. */
  readonly pictures: readonly string[];
  /** Everything that goes along, by its whole path. */
  readonly files: readonly string[];
  /** The names that did not go along because no such file lies in this folder. */
  readonly elsewhere?: readonly string[];
}

/** Can a person open the folder of this file for the AI (`/add-dir`)? */
function opens(workspace: string, path: string): boolean {
  try { return closedFolder(workspace, realpathSync.native(dirname(path))) === null; } catch { return false; }
}

/**
 * `@path` in a task attaches that file's text to the prompt, as if pasted, `@path:10-24` only these lines; of a folder its list
 * of names, and a picture goes along as a picture. A name with blanks stands in quotes: `@"my notes.md"`. Only regular files
 * inside this workspace; AMC state, version control, dependencies, credential and environment files are refused, like
 * instruction imports. An `@word` that names no file (a mention, an e-mail handle) stays plain text. `named` files (--file) go
 * along under the same rules.
 * `others`: words that name something else, such as a page of a tool program (nativeChatExtras.ts).
 * `agentId`: words also go along from a folder beside this one in which an owner lets this agent read.
 * `away`: files that a hook keeps away from the AI, by their whole path.
 */
export function attachMentionedFiles(workspace: string, text: string, named: readonly string[] = [], others: ReadonlySet<string> = new Set(), agentId?: string, away: ReadonlySet<string> = new Set()): AttachedPrompt {
  const blocks: string[] = [], files: string[] = [];
  const notes: string[] = [], refused: string[] = [], pictures: string[] = [], elsewhere: string[] = [];
  const attach = (title: string, content: string): void => { blocks.push(attachedText(title, content)); };
  const seen = new Set<string>();
  let total = 0;
  const mentioned = [...text.matchAll(FILE_NAMES)].filter(match => match[2] === undefined || !others.has(match[2])).map(match => match[1] ?? match[2]!.replace(/[.,;:!?)]+$/, ""));
  for (const [index, written] of [...named, ...mentioned].entries()) {
    if (written === "" || seen.has(written)) continue;
    seen.add(written);
    const asked = index < named.length, shown = `${asked ? "" : "@"}${escapeTerminalControls(written)}`;
    const leaveOut = (why: string): void => { notes.push(why); if (asked) refused.push(why); };
    // Looking at such a name can already make a computer sign in elsewhere.
    if (/^[\\/]{2}/.test(written)) { leaveOut(`Not attached: ${shown} can lie on another computer.`); continue; }
    const lines = askedLines(workspace, written), path = resolve(workspace, lines?.file ?? written), beside = agentId === undefined ? null : openFolderAround(workspace, agentId, path), root = beside?.root ?? workspace;
    const refusalHere = (): string | null => { const place = canonicalImportRefusal(root, path); return place === OUTSIDE ? refusedPathDetail([basename(path)]) ?? OUTSIDE : place; };
    if (away.has(path)) { leaveOut(`Not attached: ${shown}. Your hook keeps this file away from the AI.`); continue; }
    let size: number;
    const read = (bytes: number): Buffer | null => {
      try {
        const data = readBounded(root, beside?.real ?? path, bytes);
        if (beside && (nativeImageMediaType(data) !== null || data.toString("latin1", 0, 5) === "%PDF-")) {
          leaveOut(`Not attached: ${shown} is not a text file.`);
          return null;
        }
        return data;
      }
      catch { leaveOut(`Not attached: ${shown}: AMC could not read it, or it changed at this moment.`); return null; }
    };
    try {
      const stats = statSync(path);
      if (stats.isDirectory()) {
        if (!written.endsWith("/")) { leaveOut(`Not attached: ${shown} is a folder${asked || lines !== null ? "; name a file." : `. ${shown}/ gives the AI the names in it.`}`); continue; }
        const found = namesIn(root, relative(resolve(root), beside?.real ?? path), MAX_NAMES, beside?.allows);
        if (found === null) { leaveOut(`Not attached: ${shown}: AMC does not look into this folder.`); if (refusalHere() === OUTSIDE) elsewhere.push(written); continue; }
        files.push(path);
        attach(`names in ${written}`, found.names.length === 0 ? "(no names)" : found.names.join("\n") + (found.more ? "\n(and more)" : ""));
        notes.push(`Attached ${found.more ? "the first " : ""}${found.names.length} name${found.names.length === 1 ? "" : "s"} in ${shown}, not the words of the files.`);
        continue;
      }
      if (!stats.isFile()) { if (asked) leaveOut(`Not attached: ${shown} is not a file; name a file.`); continue; }
      size = stats.size;
    } catch { if (asked || /[./]/.test(written)) { leaveOut(`Not attached: ${shown} (no such file in this folder).`); elsewhere.push(written); } continue; }
    const refusal = refusalHere();
    if (refusal === OUTSIDE) {
      leaveOut(`Not attached: ${shown} lies outside this folder.${beside === null && opens(workspace, path) ? " To let the AI read in one more folder, type /add-dir and the folder in a chat." : ""}`); elsewhere.push(written);
      continue;
    }
    if (refusal !== null) { leaveOut(`Not attached: ${shown}: ${refusal.replace(/^the import/, "the file")}.`); continue; }
    const type = fileTypeForFilename(path);
    if (beside !== null && (type !== null || fileTypeForFilename(beside.real) !== null)) { leaveOut(`Not attached: ${shown} lies in a folder beside this one, and from there only words go along. Copy it into this folder.`); continue; }
    if (lines === null && type !== null) {
      pictures.push(path); files.push(path);
      // What goes along of a PDF depends on the AI, so src/documents/pdfsAtTerminal.ts says it.
      if (type !== PDF_MEDIA_TYPE) notes.push(`Attached the picture ${shown}.`);
      continue;
    }
    let part: { readonly bytes: Buffer; readonly name: string } | null = null;
    // Of a Word, Excel or PowerPoint file its words go along.
    const office = isOffice(path);
    if (office) {
      const packed = size <= OFFICE_MOST_BYTES ? read(size) : null;
      if (packed === null) { if (size > OFFICE_MOST_BYTES) leaveOut(`Not attached: ${shown} is larger than ${OFFICE_MOST_BYTES / 1024 / 1024} MB.`); continue; }
      try { part = { bytes: Buffer.from(officeWords(path, packed), "utf8"), name: `${written} (its words)` }; }
      catch (error) { leaveOut(`Not attached: ${shown}. ${(error as Error).message}`); continue; }
      size = part.bytes.length;
    }
    if (lines !== null && size <= MAX_SEARCHED_BYTES) {
      const whole: Buffer | null = part?.bytes ?? read(size);
      if (whole === null) continue;
      const taken = takeLines(whole, lines);
      if ("why" in taken) { leaveOut(`Not attached: ${shown} (${taken.why}).`); continue; }
      part = taken; size = taken.bytes.length;
    }
    if (size > MAX_FILE_BYTES || total + size > MAX_TOTAL_BYTES) {
      leaveOut(`Not attached: ${shown} ${office ? "holds too many words" : "is too large"} (${Math.ceil(size / 1024)} KB; up to ${MAX_FILE_BYTES / 1024} KB per file, ${MAX_TOTAL_BYTES / 1024} KB per task). Ask the agent to read it instead.`);
      continue;
    }
    const bytes = part?.bytes ?? read(size);
    if (bytes === null) continue;
    if (bytes.includes(0)) { leaveOut(`Not attached: ${shown} is not a text file.`); continue; }
    const content = bytes.toString("utf8");
    total += size; files.push(path);
    attach(part?.name ?? written, content);
    const count = content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
    notes.push(`Attached ${office ? "the words of " : ""}${shown} (${count} line${count === 1 ? "" : "s"}).`);
  }
  return { prompt: blocks.length === 0 ? text : `${text}\n\n${blocks.join("\n\n")}`, notes, refused, pictures, files, ...(elsewhere.length > 0 && { elsewhere }) };
}

/** The same, once the hooks of `home` were asked, the folder of the chat. A file that one of them keeps away from the AI does not go along. */
export async function attachAllowedFiles(home: string, workspace: string, text: string, named?: readonly string[], others?: ReadonlySet<string>, agentId = ""): Promise<AttachedPrompt> {
  const all = attachMentionedFiles(workspace, text, named, others, agentId), away = await keptAwayByHooks(home, agentId, all.files);
  return away.size === 0 ? all : attachMentionedFiles(workspace, text, named, others, agentId, away);
}

/** Reads the file that was checked and no other: what is open has to be the file that stands at its real place in the folder. */
export function readBounded(workspace: string, path: string, size: number): Buffer {
  const buffer = Buffer.alloc(size), real = realpathSync(path);
  const fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const open = fstatSync(fd), there = lstatSync(real);
    if (!open.isFile() || canonicalImportRefusal(workspace, real) !== null || realpathSync(real) !== real || open.ino !== there.ino || open.dev !== there.dev) throw new Error("The file changed.");
    return buffer.subarray(0, readSync(fd, buffer, 0, size, 0));
  } finally { closeSync(fd); }
}

/**
 * The harmless choices a chat ran a session with (provider, model, tool level, fewer tools, limits, reasoning, what the AI is told), so `chat --continue`
 * (or `--session`) can resume it without every flag. Kept in the person's AMC home, keyed by the workspace's real path,
 * never inside the workspace, and read only after the workspace is trusted. Where requests go (base URL), which credential
 * and credentials file are used, and every approval setting are never saved or restored: they come from the command line
 * each time, and resume itself refuses a session whose recorded composition differs. The unconfined shell, MCP servers,
 * extensions, presets and validation are never restored either. The servers that were switched on are kept by name and digest
 * (src/mcp/mcpForChat.ts): a chat goes on with exactly these, and each start checks the yes to them again.
 */
const RESTORED_CHAT_OPTIONS = ["provider", "model", "tools", "onlyTools", "maxSteps", "maxTokens", "effort", "thinking", "reasoningEffort", "thinkingBudget", "commandMinutes", "commandOutputKb",
  "cacheRetention", "maxRetries", "retryMaxDelay", "retryMaxProviderDelay", "patience", "thinkingSummary", "helpers", "contextWindow", "compactThreshold", "keepRecentSteps", ...FINE_NAMES, "style", "aboutMe"] as const;
type RestoredKey = typeof RESTORED_CHAT_OPTIONS[number];
export type ChatSettings = Partial<Record<RestoredKey, string>> & { readonly autoSummary?: false; readonly autoCompact?: false; /** The `--stop` conditions, with a space between them. */ readonly stop?: string; readonly servers?: ChatServers };

const chatSessions = (amcHome: string): string => join(amcHome, "chat-sessions");
/** Did a chat of the terminal get an answer on this computer before? */
export const chattedBefore = (amcHome = resolveAmcHome()): boolean => existsSync(chatSessions(amcHome));
function settingsDir(workspace: string, amcHome: string): string {
  let real: string;
  try { real = realpathSync(workspace); } catch { real = resolve(workspace); }
  return join(chatSessions(amcHome), createHash("sha256").update(real).digest("hex").slice(0, 32));
}

function settingsPath(workspace: string, sessionId: string, amcHome: string): string | null {
  return /^[A-Za-z0-9-]{1,128}$/.test(sessionId) ? join(settingsDir(workspace, amcHome), `${sessionId}.json`) : null;
}

export function saveChatSettings(workspace: string, sessionId: string, settings: ChatSettings, amcHome = resolveAmcHome()): void {
  const path = settingsPath(workspace, sessionId, amcHome);
  if (path === null) return;
  const kept = Object.fromEntries([...RESTORED_CHAT_OPTIONS, "autoSummary", "autoCompact", "stop", "servers"].flatMap(key => {
    const value = (settings as Record<string, unknown>)[key];
    return value === undefined ? [] : [[key, value]];
  }));
  try {
    mkdirSync(settingsDir(workspace, amcHome), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ schemaVersion: 2, sessionId, settings: kept }, null, 2)}\n`, { mode: 0o600 });
  } catch { /* Convenience only: a resume can still name its flags. */ }
}

/** The saved settings for a session, keeping only known keys with string values (or false for the two switches). */
export function loadChatSettings(workspace: string, sessionId: string, amcHome = resolveAmcHome()): ChatSettings | null {
  const path = settingsPath(workspace, sessionId, amcHome);
  if (path === null) return null;
  try {
    const row = JSON.parse(readFileSync(path, "utf8")) as { schemaVersion?: unknown; sessionId?: unknown; settings?: Record<string, unknown> };
    if (row.schemaVersion !== 2 || row.sessionId !== sessionId || row.settings === null || typeof row.settings !== "object") return null;
    const settings: Record<string, string | false> = {};
    for (const key of [...RESTORED_CHAT_OPTIONS, "stop"]) if (typeof row.settings[key] === "string" && row.settings[key] !== "") settings[key] = row.settings[key] as string;
    for (const key of ["autoSummary", "autoCompact"]) if (row.settings[key] === false) settings[key] = false;
    const servers = chatServersSchema.safeParse(row.settings.servers);
    return { ...settings as ChatSettings, ...(servers.success ? { servers: servers.data } : {}) };
  } catch { return null; }
}

/** The choices of the chat before go when an old chat brings its own. */
export const withoutChatSettings = <T extends object>(options: T): T =>
  ({ ...options, ...Object.fromEntries([...RESTORED_CHAT_OPTIONS, "autoSummary", "autoCompact", "fast", "stop"].map(key => [key, undefined])) });

/**
 * Fill in what the person did not pass from a session's saved settings; anything passed on the command line wins. The tool
 * level is left out here: chat uses a saved one as its default (chatDefaults), so it never counts as the person's own
 * choice and workspace tools still come with an approval gate.
 */
export function withChatSettings<T extends object>(options: T, settings: ChatSettings): T {
  const current = options as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...current };
  for (const key of RESTORED_CHAT_OPTIONS) if (key !== "tools" && current[key] === undefined && settings[key] !== undefined) merged[key] = settings[key];
  // Commander leaves these true unless --no-auto-summary / --no-auto-compact was passed, so only a saved false applies.
  for (const key of ["autoSummary", "autoCompact"] as const) if (settings[key] === false) merged[key] = false;
  if (settings.stop !== undefined) merged.stop = joinStops(current.stop as readonly string[] | undefined, settings.stop.split(" "));
  return merged as T;
}
