import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { askedLines, takeLines } from "../cli/ask/fileLines.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { chatServersSchema, type ChatServers } from "../mcp/mcpForChat.js";
import { canonicalImportRefusal } from "../prompt/context/instructionImports.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";

const MAX_FILE_BYTES = 100 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024;
/** So much of a file is read to find the lines that somebody asked for. */
const MAX_SEARCHED_BYTES = 32 * 1024 * 1024;

export interface AttachedPrompt {
  readonly prompt: string;
  /** One line per @file: attached, or why not. */
  readonly notes: readonly string[];
  /** The lines of those `named` files that did not go along. */
  readonly refused: readonly string[];
}

/**
 * `@path` in a task attaches that file's text to the prompt, as if pasted. Only regular text files inside this
 * workspace; AMC state, version control, dependencies, credential and environment files are refused, like instruction
 * imports. An `@word` that names no file (a mention, an e-mail handle) stays plain text. `named` files (--file) go along
 * under the same rules, and their names may hold blanks. `path:10-24` attaches only these lines.
 * `others`: words that name something else, such as a page of a tool program (nativeChatExtras.ts).
 */
export function attachMentionedFiles(workspace: string, text: string, named: readonly string[] = [], others: ReadonlySet<string> = new Set()): AttachedPrompt {
  const blocks: string[] = [];
  const notes: string[] = [], refused: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  const mentioned = [...text.matchAll(/(?:^|\s)@([^\s]+)/g)].map(match => match[1]!).filter(word => !others.has(word)).map(word => word.replace(/[.,;:!?)]+$/, ""));
  for (const [index, written] of [...named, ...mentioned].entries()) {
    if (written === "" || seen.has(written)) continue;
    seen.add(written);
    const asked = index < named.length, shown = `${asked ? "" : "@"}${escapeTerminalControls(written)}`;
    const leaveOut = (why: string): void => { notes.push(why); if (asked) refused.push(why); };
    const lines = askedLines(workspace, written), path = resolve(workspace, lines?.file ?? written);
    let size: number;
    try {
      const stats = statSync(path);
      if (!stats.isFile()) { if (asked || stats.isDirectory()) leaveOut(`Not attached: ${shown} is ${stats.isDirectory() ? "a folder" : "not a file"}; name a file.`); continue; }
      size = stats.size;
    } catch { if (asked || /[./]/.test(written)) leaveOut(`Not attached: ${shown} (no such file in this folder).`); continue; }
    const refusal = canonicalImportRefusal(workspace, path);
    if (refusal !== null) { leaveOut(`Not attached: ${shown}: ${refusal.replace(/^the import/, "the file")}.`); continue; }
    const taken = lines === null || size > MAX_SEARCHED_BYTES ? null : takeLines(readBounded(path, size), lines);
    if (taken !== null && "why" in taken) { leaveOut(`Not attached: ${shown} (${taken.why}).`); continue; }
    size = taken?.bytes.length ?? size;
    if (size > MAX_FILE_BYTES || total + size > MAX_TOTAL_BYTES) {
      leaveOut(`Not attached: ${shown} is too large (${Math.ceil(size / 1024)} KB; up to ${MAX_FILE_BYTES / 1024} KB per file, ${MAX_TOTAL_BYTES / 1024} KB per task). Ask the agent to read it instead.`);
      continue;
    }
    const bytes = taken?.bytes ?? readBounded(path, size);
    if (bytes.includes(0)) { leaveOut(`Not attached: ${shown} is not a text file.`); continue; }
    const content = bytes.toString("utf8");
    total += size;
    const fence = "`".repeat(Math.max(3, ...[...content.matchAll(/`+/g)].map(run => run[0].length + 1)));
    blocks.push(`Attached file ${taken?.name ?? written}:\n${fence}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`);
    const count = content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
    notes.push(`Attached ${shown} (${count} line${count === 1 ? "" : "s"}).`);
  }
  return { prompt: blocks.length === 0 ? text : `${text}\n\n${blocks.join("\n\n")}`, notes, refused };
}

function readBounded(path: string, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, "r");
  try { return buffer.subarray(0, readSync(fd, buffer, 0, size, 0)); } finally { closeSync(fd); }
}

/**
 * The harmless choices a chat ran a session with (provider, model, tool level, limits, reasoning), so `chat --continue`
 * (or `--session`) can resume it without every flag. Kept in the person's AMC home, keyed by the workspace's real path,
 * never inside the workspace, and read only after the workspace is trusted. Where requests go (base URL), which credential
 * and credentials file are used, and every approval setting are never saved or restored: they come from the command line
 * each time, and resume itself refuses a session whose recorded composition differs. The unconfined shell, MCP servers,
 * extensions, presets and validation are never restored either. The servers that were switched on are kept by name and digest
 * (src/mcp/mcpForChat.ts): a chat goes on with exactly these, and each start checks the yes to them again.
 */
const RESTORED_CHAT_OPTIONS = ["provider", "model", "tools", "maxSteps", "maxTokens", "effort", "thinking", "reasoningEffort", "thinkingBudget",
  "cacheRetention", "maxRetries", "retryMaxDelay", "retryMaxProviderDelay", "contextWindow", "compactThreshold"] as const;
type RestoredKey = typeof RESTORED_CHAT_OPTIONS[number];
export type ChatSettings = Partial<Record<RestoredKey, string>> & { readonly autoSummary?: false; readonly autoCompact?: false; readonly servers?: ChatServers };

function settingsDir(workspace: string, amcHome: string): string {
  let real: string;
  try { real = realpathSync(workspace); } catch { real = resolve(workspace); }
  return join(amcHome, "chat-sessions", createHash("sha256").update(real).digest("hex").slice(0, 32));
}

function settingsPath(workspace: string, sessionId: string, amcHome: string): string | null {
  return /^[A-Za-z0-9-]{1,128}$/.test(sessionId) ? join(settingsDir(workspace, amcHome), `${sessionId}.json`) : null;
}

export function saveChatSettings(workspace: string, sessionId: string, settings: ChatSettings, amcHome = resolveAmcHome()): void {
  const path = settingsPath(workspace, sessionId, amcHome);
  if (path === null) return;
  const kept = Object.fromEntries([...RESTORED_CHAT_OPTIONS, "autoSummary", "autoCompact", "servers"].flatMap(key => {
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
    for (const key of RESTORED_CHAT_OPTIONS) if (typeof row.settings[key] === "string" && row.settings[key] !== "") settings[key] = row.settings[key] as string;
    for (const key of ["autoSummary", "autoCompact"]) if (row.settings[key] === false) settings[key] = false;
    const servers = chatServersSchema.safeParse(row.settings.servers);
    return { ...settings as ChatSettings, ...(servers.success ? { servers: servers.data } : {}) };
  } catch { return null; }
}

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
  return merged as T;
}
