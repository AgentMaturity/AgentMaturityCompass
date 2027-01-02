import { lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { listContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { highWaterKey, highWaterPath, readHighWater, recordHighWater, workspaceScope, type HighWaterOptions } from "../keys/highWater.js";
import { writeFileAtomic } from "../utils/fs.js";
import { keepHookTexts, keptHookTexts, readHookTexts } from "./hookTexts.js";
import { hookArgvRefusal } from "./nativeCommandHookArgv.js";
import { assertHookProgram } from "./personHooks.js";
import { controlNoteFields, type ControlNote } from "../governor/controlNote.js";

/**
 * Operator command hooks for the native loop (SH-EXT-01): `<workspace>/.amc/hooks.json`.
 *
 * The file shape is Claude Code's `hooks.json` so one file can be carried across harnesses, but the AUTHORITY MODEL is
 * AMC's (decision D55): a hook observes, or denies on the deny-capable events (PermissionRequest may also force the
 * question). It can never allow, rewrite arguments, add context or reach past an approval.
 *
 * TRUST. A hooks.json is attacker-writable workspace state that causes commands to run with the operator's rights on
 * every platform. A signature made with the workspace's own keyset would not do: AMC adopts an unseen keyset on first
 * use, so a cloned repository could sign its own hooks. The file therefore runs only after the operator accepted its
 * TRUST VALUE on THIS machine (`amc native-extension hooks trust --sha256 ...`), recorded in the per-machine high-water
 * store outside every workspace. Until then the file is not ignored: deny-capable events deny and observe events
 * report, because a guard an operator configured must never switch itself off because someone edited the file. For the
 * same reason a trusted file that goes MISSING fails closed until the operator restores it or retires the mark with
 * `hooks untrust`.
 *
 * WHAT THE ACCEPTANCE BINDS (S6). An interpreter must name an exact file under `.amc/hooks/`. The trust
 * value combines the hooks.json digest with every regular file's digest in that tree, including local imports.
 * The other permitted command is an absolute executable outside the workspace, without arguments.
 * Script files are rechecked before every spawn and run from a verified private copy.
 *
 * SWITCHED OFF. `off: true` at a handler and `allOff: true` at the top stand in this file and nowhere else, so they are part
 * of what somebody trusts: the comparison with the trusted version comes first, and the words count only after it. A file
 * where all are off then reads as absent, with its list beside it (`paused`). src/extensions/hookSwitch.ts writes the words.
 */

export const NATIVE_COMMAND_HOOK_EVENTS = ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop",
  "SessionStart", "SessionEnd", "SubagentStop", "PreCompact", "Notification", "PostCompact", "SubagentStart", "PermissionRequest"] as const;
export type NativeCommandHookEvent = typeof NATIVE_COMMAND_HOOK_EVENTS[number];
/** Events this build fires (HP-28: all of them; `hooks inspect` still reports the flag per handler). */
export const NATIVE_COMMAND_HOOK_EMITTED: readonly NativeCommandHookEvent[] = Object.freeze([...NATIVE_COMMAND_HOOK_EVENTS]);
/** Events whose hooks can refuse. PermissionRequest may also answer `ask`; no event lets a hook allow. */
export const NATIVE_COMMAND_HOOK_DENY_EVENTS: readonly NativeCommandHookEvent[] = Object.freeze(["PreToolUse", "UserPromptSubmit", "PermissionRequest"]);

export const NATIVE_COMMAND_HOOK_LIMITS = Object.freeze({
  fileBytes: 65_536, handlers: 32, matcherBytes: 256, commandBytes: 4_096, argv: 64,
  defaultTimeoutMs: 10_000, maxTimeoutMs: 60_000, inputBytes: 32_768, outputBytes: 65_536, reasonBytes: 256,
  /** Per file under .amc/hooks/; the digest of a bigger file cannot be bound, so the file is invalid. */
  referenceBytes: 4_194_304, referenceFiles: 256
});
/** The only workspace directory a hook may load code from: AMC's tools never write under .amc/. */
export const NATIVE_COMMAND_HOOKS_DIR = ".amc/hooks";

export class NativeCommandHookError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "NativeCommandHookError"; }
}

/** Exact names, `|` lists and a trailing `*` prefix glob; nothing else, so there is no regular-expression surface. */
const MATCHER_TOKEN = /^[A-Za-z0-9_.-]{1,64}\*?$/;
function parseCommandHookMatcher(matcher: string): readonly string[] | "*" {
  const trimmed = matcher.trim();
  if (trimmed === "" || trimmed === "*") return "*";
  if (Buffer.byteLength(trimmed) > NATIVE_COMMAND_HOOK_LIMITS.matcherBytes) throw new NativeCommandHookError("MATCHER_INVALID", "A hook matcher exceeds 256 bytes.");
  const tokens = trimmed.split("|").map(token => token.trim());
  if (tokens.some(token => !MATCHER_TOKEN.test(token))) {
    throw new NativeCommandHookError("MATCHER_INVALID", `Hook matcher ${JSON.stringify(trimmed)} is not an exact tool name, a |-list of names, or a name* prefix; regular expressions are not supported.`);
  }
  return tokens;
}
/** What AMC's own hook "Keep the AI away from certain files" listened to at first, and what it listens to now. A hook that was made at first listens to all of it too. */
export const FIRST_KEEP_AWAY = "fs.read|fs.write|fs.edit|apply_patch|ls|glob|grep|bash|job_start|terminal_open|terminal_send";
export const KEEP_AWAY = `${FIRST_KEEP_AWAY}|folder_read|skill.load|mcp_*|acp_delegate*`;
/** `folder_read` reads, lists and searches in a folder beside this one. A hook for one of these three is meant for it as well, or it would look away there. */
const BESIDE = ["folder_read", "fs.read", "ls", "grep"];
export function commandHookMatches(matcher: string, toolName: string): boolean {
  const parsed = parseCommandHookMatcher(matcher === FIRST_KEEP_AWAY ? KEEP_AWAY : matcher), names = toolName === BESIDE[0] ? BESIDE : [toolName];
  if (parsed === "*") return true;
  return parsed.some(token => names.some(name => token.endsWith("*") ? name.startsWith(token.slice(0, -1)) : token === name));
}

const commandSchema = z.union([
  z.string().min(1).max(NATIVE_COMMAND_HOOK_LIMITS.commandBytes),
  z.array(z.string().min(1).max(NATIVE_COMMAND_HOOK_LIMITS.commandBytes)).min(1).max(NATIVE_COMMAND_HOOK_LIMITS.argv)
]);
const handlerSchema = z.object({
  type: z.literal("command"),
  command: commandSchema,
  /** Seconds, as in Claude Code's file; 1 through 60. */
  timeout: z.number().int().min(1).max(NATIVE_COMMAND_HOOK_LIMITS.maxTimeoutMs / 1000).optional(),
  /** PreToolUse only: run on an input over 32 KiB with `tool_input: null`; without it such a call is denied. */
  acceptTruncatedInput: z.boolean().optional(),
  /** A person paused this one (hookSwitch.ts). A build before it refuses a file that uses it (the schema is strict). */
  off: z.boolean().optional(),
  /** The program was written for Claude Code or Codex and gets the names that it knows (claudeHookInput.ts). An older build refuses the file. */
  speaks: z.enum(["claude-code", "codex"]).optional(),
  /** HL-05: notes only. A build before them refuses a file that uses them (the schema is strict). */
  ...controlNoteFields
}).strict();
const groupSchema = z.object({ matcher: z.string().max(NATIVE_COMMAND_HOOK_LIMITS.matcherBytes).optional(), hooks: z.array(handlerSchema).min(1) }).strict();
const fileSchema = z.object({ hooks: z.object(Object.fromEntries(NATIVE_COMMAND_HOOK_EVENTS.map(event => [event, z.array(groupSchema).optional()]))).strict(), allOff: z.boolean().optional() }).strict();

export interface NativeCommandHookHandler {
  readonly event: NativeCommandHookEvent;
  readonly matcher: string;
  /** Never shell-interpreted. A string `command` is split on whitespace only. */
  readonly argv: readonly string[];
  readonly timeoutMs: number;
  readonly acceptTruncatedInput: boolean;
  readonly speaks?: "claude-code" | "codex";
  /** 1-based position among the event's handlers, for reports. */
  readonly index: number;
  /** HL-05: set only when the handler states at least one note, so a handler without notes keeps its earlier shape. */
  readonly controlNote?: ControlNote;
}

/** The handlers that run, and the ones that a person switched off. Each keeps the number that it has in the file. */
interface HookList { readonly handlers: readonly NativeCommandHookHandler[]; readonly off?: readonly NativeCommandHookHandler[]; readonly allOff?: true }
export function parseNativeCommandHooks(text: string): readonly NativeCommandHookHandler[] { return hookListOf(text).handlers; }
function hookListOf(text: string): HookList {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new NativeCommandHookError("HOOKS_INVALID", "hooks.json is not valid JSON."); }
  const parsed = fileSchema.safeParse(value);
  if (!parsed.success) throw new NativeCommandHookError("HOOKS_INVALID", `hooks.json is not a valid hooks file: ${parsed.error.issues[0]?.path.join("/") || "root"}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  const handlers: NativeCommandHookHandler[] = [], off: NativeCommandHookHandler[] = [], allOff = parsed.data.allOff === true;
  for (const event of NATIVE_COMMAND_HOOK_EVENTS) {
    let index = 0;
    for (const group of parsed.data.hooks[event] ?? []) {
      const matcher = group.matcher ?? "";
      parseCommandHookMatcher(matcher);
      for (const handler of group.hooks) {
        const { type: _type, command: _command, timeout: _timeout, acceptTruncatedInput: _accept, off: paused, speaks, ...controlNote } = handler;
        const argv = typeof handler.command === "string" ? handler.command.split(/\s+/).filter(part => part.length > 0) : [...handler.command];
        if (argv.length === 0 || argv.length > NATIVE_COMMAND_HOOK_LIMITS.argv) throw new NativeCommandHookError("HOOKS_INVALID", `A ${event} hook has an empty or oversized command.`);
        const refused = hookArgvRefusal(event, argv, NATIVE_COMMAND_HOOKS_DIR);
        if (refused !== undefined) throw new NativeCommandHookError("HOOKS_INVALID", refused);
        (allOff || paused === true ? off : handlers).push(Object.freeze({ event, matcher, argv: Object.freeze(argv), index: ++index,
          timeoutMs: (handler.timeout ?? NATIVE_COMMAND_HOOK_LIMITS.defaultTimeoutMs / 1000) * 1000,
          acceptTruncatedInput: handler.acceptTruncatedInput === true,
          ...(speaks === undefined ? {} : { speaks }),
          ...(Object.values(controlNote).some(value => value !== undefined) ? { controlNote: Object.freeze(controlNote) } : {}) }));
      }
    }
  }
  if (handlers.length + off.length > NATIVE_COMMAND_HOOK_LIMITS.handlers) throw new NativeCommandHookError("HOOKS_INVALID", `hooks.json declares more than ${NATIVE_COMMAND_HOOK_LIMITS.handlers} handlers.`);
  return { handlers: Object.freeze(handlers), ...(off.length > 0 ? { off: Object.freeze(off) } : {}), ...(allOff ? { allOff } : {}) };
}

/** A file under .amc/hooks/, bound into the trust mark. `rel` is POSIX-separated, relative to the workspace. */
export interface NativeCommandHookReference { readonly rel: string; readonly sha256: string }

/** Every regular file under .amc/hooks/ with its digest. A symlink, special file or over-cap file throws: it cannot be bound. */
export function hooksTreeReferences(root: string): readonly NativeCommandHookReference[] {
  const refs: NativeCommandHookReference[] = [];
  const walk = (rel: string): void => {
    for (const name of listContainedDir(root, rel).sort()) {
      const child = `${rel}/${name}`;
      const stat = lstatSync(join(root, ...child.split("/")));
      if (stat.isDirectory()) { walk(child); continue; }
      const bytes = readContainedOrNull(root, child, NATIVE_COMMAND_HOOK_LIMITS.referenceBytes); // throws for a symlink or a special file
      if (bytes === null) throw new NativeCommandHookError("HOOKS_INVALID", `${child} disappeared while its digest was being bound.`);
      refs.push(Object.freeze({ rel: child, sha256: sha256Hex(bytes) }));
      if (refs.length > NATIVE_COMMAND_HOOK_LIMITS.referenceFiles) throw new NativeCommandHookError("HOOKS_INVALID", `${NATIVE_COMMAND_HOOKS_DIR}/ holds more than ${NATIVE_COMMAND_HOOK_LIMITS.referenceFiles} files; trust cannot bind it.`);
    }
  };
  if (listContainedDir(root, ".amc").includes("hooks")) walk(NATIVE_COMMAND_HOOKS_DIR);
  return Object.freeze(refs);
}

function commandHookReferences(root: string, handlers: readonly NativeCommandHookHandler[]): readonly NativeCommandHookReference[] {
  const references = hooksTreeReferences(root);
  for (const { argv } of handlers) {
    assertHookProgram(root, argv[0]!);
    const script = argv[1];
    if (script !== undefined && !references.some(reference => reference.rel === script)) {
      throw new NativeCommandHookError("HOOKS_INVALID", `Hook script ${script} must be an existing regular file under ${NATIVE_COMMAND_HOOKS_DIR}/, spelled exactly as stored.`);
    }
  }
  return references;
}

/**
 * What the operator types and the high-water store records: the file digest alone when nothing under .amc/hooks/ is
 * bound, otherwise the file digest bound to every bound file's digest. `hooks inspect` prints it with its parts.
 */
export function commandHookTrustMark(sha256: string, references: readonly NativeCommandHookReference[]): string {
  return references.length === 0 ? sha256 : sha256Hex(JSON.stringify([sha256, references.map(reference => [reference.rel, reference.sha256])]));
}

export const NATIVE_COMMAND_HOOKS_REL = ".amc/hooks.json";
export interface ParsedHooks extends HookList { readonly references: readonly NativeCommandHookReference[]; readonly mark: string; readonly sha256: string }
/**
 * These bytes as a whole, for loading, trusting and switching alike. A handler that is switched off needs no program, so
 * one whose program is gone can be switched off too. The trust value covers the file, whatever runs of it.
 */
export function readHooksFile(root: string, bytes: Buffer): ParsedHooks {
  const list = hookListOf(bytes.toString("utf8")), references = commandHookReferences(root, list.handlers), sha256 = sha256Hex(bytes);
  return { ...list, references, sha256, mark: commandHookTrustMark(sha256, references) };
}
export type NativeCommandHookLoad =
  /** `paused`: this machine trusts the file, and every hook in it is switched off. */
  | { readonly status: "absent"; readonly path: string; readonly paused?: ParsedHooks }
  | ({ readonly status: "trusted"; readonly path: string } & ParsedHooks)
  /** Parses, but this machine has not accepted its current trust value; handlers and references are for review only. */
  | ({ readonly status: "untrusted"; readonly path: string; readonly reason: string } & ParsedHooks)
  /** `missing`: this machine trusts a file here, and it is gone. */
  | { readonly status: "invalid"; readonly path: string; readonly sha256: string | null; readonly reason: string; readonly missing?: true };

const trustKey = (workspace: string) => highWaterKey("hooks-trusted", workspaceScope(workspace));
/** `hooks untrust` records this in place of a mark; the store is append-only, so retirement is a value, not a deletion. */
const RETIRED_MARK = sha256Hex(Buffer.from("amc.hooks-trusted.retired"));

/** The trust mark this machine accepted for the workspace's hooks.json, or null when none is recorded or it was retired. */
export function trustedCommandHooksMark(workspace: string, opts: HighWaterOptions = {}): string | null {
  const mark = readHighWater(trustKey(workspace), opts)?.sha256 ?? null;
  return mark === RETIRED_MARK ? null : mark;
}

/**
 * What the operator accepted, kept beside the trust store (`<AMC home>/state/hooks-trusted/`) so that a process starting
 * after a change can name the files that changed. Advisory only: the mark in the high-water store alone decides trust,
 * and a missing, unreadable or different record leaves the refusal unspecific, never more permissive.
 */
const acceptedRel = (workspace: string) => `hooks-trusted/${sha256Hex(workspaceScope(workspace))}.json`;
const stateDir = (opts: HighWaterOptions) => dirname(highWaterPath(opts));
/** Another file beside that record, for what belongs to the hooks of this folder. */
export const hooksStatePlace = (workspace: string, what: string, opts: HighWaterOptions = {}): string => join(stateDir(opts), acceptedRel(workspace).replace(/\.json$/, `.${what}.json`));
/** Every file of the accepted version with its digest, the hooks file first; null when the record cannot say. */
function acceptedFiles(workspace: string, trusted: string, opts: HighWaterOptions): ReadonlyMap<string, string> | null {
  let accepted: { mark?: unknown; sha256?: unknown; references?: unknown } | null;
  try { const bytes = readContainedOrNull(stateDir(opts), acceptedRel(workspace), 1_048_576); accepted = bytes === null ? null : JSON.parse(bytes.toString("utf8")); }
  catch { return null; } // advisory: an unreadable record only leaves the refusal unspecific
  if (accepted === null || accepted.mark !== trusted || typeof accepted.sha256 !== "string" || !Array.isArray(accepted.references)) return null;
  return new Map([[NATIVE_COMMAND_HOOKS_REL, accepted.sha256], ...(accepted.references as NativeCommandHookReference[]).map(({ rel, sha256 }): [string, string] => [rel, sha256])]);
}
function changedSinceAcceptance(workspace: string, trusted: string, sha256: string, references: readonly NativeCommandHookReference[], opts: HighWaterOptions): readonly string[] {
  const was = acceptedFiles(workspace, trusted, opts);
  if (was === null) return [];
  return [...(was.get(NATIVE_COMMAND_HOOKS_REL) === sha256 ? [] : [NATIVE_COMMAND_HOOKS_REL]),
    ...references.filter(reference => was.get(reference.rel) !== reference.sha256).map(reference => reference.rel),
    ...[...was.keys()].filter(rel => rel !== NATIVE_COMMAND_HOOKS_REL && !references.some(reference => reference.rel === rel))];
}

/**
 * For the person who looks again: the files that changed since this machine trusted hooks here, the texts of that version
 * when AMC kept them, and the files it had. Null when this machine trusts no hooks of this folder. It decides nothing.
 */
export function hooksTrustedBefore(workspace: string, load: NativeCommandHookLoad, opts: HighWaterOptions = {}): { readonly changed: readonly string[]; readonly texts: ReadonlyMap<string, string> | null; readonly had: ReadonlySet<string> } | null {
  const mark = trustedCommandHooksMark(workspace, opts);
  if (mark === null) return null;
  return { changed: load.status === "untrusted" ? changedSinceAcceptance(workspace, mark, load.sha256, load.references, opts) : [],
    texts: keptHookTexts(stateDir(opts), acceptedRel(workspace), mark), had: new Set(acceptedFiles(workspace, mark, opts)?.keys()) };
}

function record(workspace: string, mark: string, opts: HighWaterOptions): void {
  const previous = readHighWater(trustKey(workspace), opts);
  if (previous?.sha256 === mark) return;
  if (!recordHighWater(trustKey(workspace), (previous?.sequence ?? 0) + 1, mark, opts)) {
    throw new NativeCommandHookError("HOOKS_TRUST_NOT_RECORDED", "The trust mark could not be recorded: this machine's AMC home is not writable, so nothing was accepted.");
  }
}

/**
 * Record the operator's explicit acceptance of the file's current trust value: the file digest bound to the digests of
 * every file under .amc/hooks/. Refused when the value typed is not exactly that mark, or when it cannot be recorded.
 */
export function trustNativeCommandHooks(workspace: string, expected: string, opts: HighWaterOptions = {}): { readonly path: string; readonly sha256: string; readonly mark: string; readonly handlers: number; readonly references: readonly NativeCommandHookReference[] } {
  const root = resolve(workspace), path = resolve(root, NATIVE_COMMAND_HOOKS_REL);
  const bytes = readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes);
  if (bytes === null) throw new NativeCommandHookError("HOOKS_ABSENT", `${path} does not exist.`);
  const { sha256, handlers, references, mark } = readHooksFile(root, bytes); // never trust bytes that cannot load
  if (!/^[0-9a-f]{64}$/.test(expected) || expected !== mark) {
    throw new NativeCommandHookError("HOOKS_DIGEST_MISMATCH", `${path} has trust value ${mark} (file sha256 ${sha256}${references.length === 0 ? "" : `, bound to ${references.length} file(s) under ${NATIVE_COMMAND_HOOKS_DIR}/`}); review the file and its bound files with hooks inspect, then pass exactly that value to --sha256.`);
  }
  // The parts first: a recorded mark then always has them beside it (a part without its mark is never read).
  try {
    writeFileAtomic(join(stateDir(opts), acceptedRel(workspace)), `${JSON.stringify({ mark, sha256, references })}\n`, 0o600);
    keepHookTexts(stateDir(opts), acceptedRel(workspace), mark, readHookTexts(root, [{ rel: NATIVE_COMMAND_HOOKS_REL, sha256 }, ...references]) ?? []);
  }
  catch (error) { throw new NativeCommandHookError("HOOKS_TRUST_NOT_RECORDED", `The trust mark could not be recorded (${error instanceof Error ? error.message : "write failed"}), so nothing was accepted.`); }
  record(workspace, mark, opts);
  return { path, sha256, mark, handlers: handlers.length, references };
}

/** Retire this machine's acceptance, so a missing or present file is untrusted again (and a missing one no longer fails closed). */
export function untrustNativeCommandHooks(workspace: string, opts: HighWaterOptions = {}): { readonly path: string; readonly retired: boolean } {
  const path = resolve(workspace, NATIVE_COMMAND_HOOKS_REL);
  const had = trustedCommandHooksMark(workspace, opts) !== null;
  if (had) record(workspace, RETIRED_MARK, opts);
  return { path, retired: had };
}

/** Read the workspace hooks file and say exactly how it stands; never throws for a file problem. */
export function loadNativeCommandHooks(workspace: string, opts: HighWaterOptions = {}): NativeCommandHookLoad {
  const root = resolve(workspace), path = resolve(root, NATIVE_COMMAND_HOOKS_REL);
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes); }
  catch (error) { return { status: "invalid", path, sha256: null, reason: error instanceof Error && /exceeds/.test(error.message) ? "hooks.json exceeds 64 KiB" : "hooks.json could not be read as a regular file" }; }
  const trusted = trustedCommandHooksMark(workspace, opts);
  if (bytes === null) {
    if (trusted === null) return { status: "absent", path };
    // A guard the operator configured does not switch itself off because the file was deleted or renamed.
    return { status: "invalid", path, sha256: null, missing: true, reason: `${path} is missing but this machine trusts a hooks file for the workspace; restore it, or retire the acceptance with: amc native-extension hooks untrust` };
  }
  const sha256 = sha256Hex(bytes);
  let parsed: ParsedHooks;
  try { parsed = readHooksFile(root, bytes); } catch (error) { return { status: "invalid", path, sha256, reason: error instanceof Error ? error.message : "hooks.json is invalid" }; }
  const accept = `review it and its bound files (amc native-extension hooks inspect), then run: amc native-extension hooks trust --sha256 ${parsed.mark}`;
  if (trusted === null) return { status: "untrusted", path, ...parsed, reason: `${path} (sha256 ${sha256}) is not trusted on this machine; ${accept}` };
  if (parsed.mark !== trusted) {
    const changed = changedSinceAcceptance(workspace, trusted, sha256, parsed.references, opts);
    const what = changed.length === 0 ? `${path} (sha256 ${sha256}) or a file under ${NATIVE_COMMAND_HOOKS_DIR}/` : changed.join(", ");
    return { status: "untrusted", path, ...parsed, reason: `${what} changed since this machine trusted it; ${accept}` };
  }
  // Only now: a word that somebody wrote into the file since the trust switches nothing off.
  if (parsed.handlers.length === 0 && parsed.off !== undefined) return { status: "absent", path, paused: parsed };
  return { status: "trusted", path, ...parsed };
}

/** Before every spawn: the bound files must still have the digests trust recorded. Names the file that changed. */
export function staleCommandHookReferences(workspace: string, load: Extract<NativeCommandHookLoad, { status: "trusted" }>): string | undefined {
  let current: readonly NativeCommandHookReference[];
  try { current = commandHookReferences(resolve(workspace), load.handlers); }
  catch (error) { return `a file under ${NATIVE_COMMAND_HOOKS_DIR}/ bound by ${load.path} can no longer be read as a regular file (${error instanceof Error ? error.message : "unreadable"})`; }
  if (commandHookTrustMark(load.sha256, current) === load.mark) return undefined;
  const was = new Map(load.references.map(reference => [reference.rel, reference.sha256]));
  const changed = current.find(reference => was.get(reference.rel) !== reference.sha256)?.rel ?? load.references.find(reference => !current.some(now => now.rel === reference.rel))?.rel ?? NATIVE_COMMAND_HOOKS_DIR;
  return `${changed} changed since this machine trusted ${load.path}; review the change, then run: amc native-extension hooks trust --sha256 ${commandHookTrustMark(load.sha256, current)}`;
}
