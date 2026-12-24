import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { hooksComponent } from "../harness/harnessWorkspace.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { houseChanged } from "../org/houseEvents.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { strangeTools } from "../skills/claudeToolNames.js";
import { StepRefusal } from "../studio/localOwner.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { readHooks, type HooksState } from "./hookDesk.js";
import { asSteps, changed, NOT_NOW, refuse, refuseHookDecisions, type HookStep } from "./hookSteps.js";
import { readHookTexts } from "./hookTexts.js";
import { hookSentence } from "./hookWords.js";
import { hookArgvRefusal, outsideHookWorkspace, resolveHookProgram } from "./nativeCommandHookArgv.js";
import { commandHookTrustMark, hooksTreeReferences, loadNativeCommandHooks, NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOK_LIMITS, NATIVE_COMMAND_HOOKS_DIR, NATIVE_COMMAND_HOOKS_REL,
  NativeCommandHookError, parseNativeCommandHooks, trustNativeCommandHooks, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";
import { formatHook, formattersHere, keepAwayHook } from "./readyHooks.js";
import { HOOKS_COUNT, NEW_HOOK_STOPS, NEW_HOOK_WAITS } from "./whenItCounts.js";

/**
 * A new hook by a form (docs/NATIVE_HOOKS.md). The browser sends the choices and nothing else. AMC makes the script and the
 * hooks file from them, shows both, and makes them once more when the person says yes: the fingerprint of what they read
 * has to come out again. The script is written first, then the file, then exactly this version is trusted. When one of these
 * steps fails, the folder holds a version that nobody trusts, so AMC refuses there instead of letting anything through.
 */
const LANGUAGES: Readonly<Record<"sh" | "node" | "python3", string>> = { sh: "sh", node: "js", python3: "py" };
export const hookFormBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("format"), formatter: z.string().min(1).max(40) }),
  z.strictObject({ kind: z.literal("keep"), names: z.array(z.string().max(200)).min(1).max(20) }),
  z.strictObject({ kind: z.literal("own"), event: z.enum(NATIVE_COMMAND_HOOK_EVENTS), tools: z.string().max(NATIVE_COMMAND_HOOK_LIMITS.matcherBytes), seconds: z.int().min(1).max(NATIVE_COMMAND_HOOK_LIMITS.maxTimeoutMs / 1000),
    runs: z.discriminatedUnion("by", [z.strictObject({ by: z.literal("program"), path: z.string().min(1).max(1_024) }),
      z.strictObject({ by: z.literal("script"), language: z.enum(["sh", "node", "python3"]), text: z.string().min(1).max(NATIVE_COMMAND_HOOK_LIMITS.fileBytes) })]) })
]);
export type HookForm = z.infer<typeof hookFormBody>;

/** What the form makes, before it stands anywhere. `script` null: a program that stands on this computer. */
interface Made { readonly event: NativeCommandHookEvent; readonly matcher: string; readonly why?: string; readonly seconds?: number; readonly acceptTruncatedInput?: true; readonly name: string;
  readonly script: { readonly language: keyof typeof LANGUAGES; readonly text: string } | null; readonly program?: string; readonly warnings: readonly string[] }

const KEEP_LIMIT = "It looks at the names in the action. A command, a program or a search in a whole folder can still reach such a file without naming it.";
const NAME = /^[A-Za-z0-9._@+*/ -]+$/;
function keepNames(names: readonly string[]): readonly string[] {
  const clean = [...new Set(names.map(name => name.trim().replace(/\/+$/, "")).filter(Boolean))];
  if (clean.length === 0) throw refuse("HOOKS_FORM", "Name at least one file or folder.");
  for (const name of clean) {
    if (name.startsWith("/") || name.startsWith("~") || name.split("/").some(part => part === "" || part === "." || part === "..")) throw refuse("HOOKS_FORM", "Write each name as it stands in this folder, such as .env or letters/private.");
    if (!NAME.test(name)) throw refuse("HOOKS_FORM", "AMC can compare names with the letters A to Z, digits, spaces and . _ - @ + only. Put a * for every other letter.");
    if (name.replace(/[*/ .]/g, "").length < 2) throw refuse("HOOKS_FORM", "This name fits too many files. Write more of it.");
  }
  return clean;
}
function ownTools(event: NativeCommandHookEvent, tools: string): { matcher: string; warnings: string[] } {
  if (event === "UserPromptSubmit" || event === "Stop") return { matcher: "", warnings: [] };
  const names = tools.split(/[\s,|]+/).filter(Boolean);
  if (names.some(name => !/^(?:[A-Za-z0-9_.-]{1,64}\*?|\*)$/.test(name))) throw refuse("HOOKS_FORM", "Name the tools exactly, or the start of a name with *.");
  const strange = ["PreToolUse", "PostToolUse", "PermissionRequest"].includes(event) ? strangeTools(names.filter(name => !name.endsWith("*"))) : [];
  return { matcher: names.join("|"), warnings: strange.length === 0 ? [] : [`AMC itself has no tool with the name ${strange.join(", ")}. The hook runs only when such a tool is there.`] };
}
/** The person's own program, by its whole path. The words of the hooks file itself name a line that nobody typed here. */
function ownProgram(workspace: string, event: NativeCommandHookEvent, path: string): string {
  const missing = (): StepRefusal => refuse("HOOKS_FORM", "AMC did not find this program. Write its whole path, such as /usr/local/bin/my-check.");
  const program = path.trim();
  let outside: string | null;
  try { outside = outsideHookWorkspace(workspace, program); } catch { throw missing(); }
  if (outside === null && program.startsWith("/")) throw refuse("HOOKS_FORM", "This program stands in the folder where the AI works, so an AI could change it. Choose one that stands outside.");
  if (outside === null) throw missing();
  const refused = hookArgvRefusal(event, [program], NATIVE_COMMAND_HOOKS_DIR);
  if (refused !== undefined) throw refuse("HOOKS_FORM", `${refused} Write a script instead.`);
  try { resolveHookProgram(program, workspace); } catch { throw refuse("HOOKS_FORM", "AMC cannot start this program. Choose one that may run on its own."); }
  return program;
}

function made(workspace: string, form: HookForm): Made {
  if (form.kind === "keep") {
    const { script, ...hook } = keepAwayHook(keepNames(form.names));
    // The names of the files arrive whole, however long the text is that goes into them; a command that is too long is refused by the script.
    return { ...hook, acceptTruncatedInput: true, why: hook.why.length > 500 ? `${hook.why.slice(0, 497)}...` : hook.why, script: { language: "sh", text: script }, warnings: [KEEP_LIMIT] };
  }
  if (form.kind === "format") {
    const found = formattersHere(workspace).find(one => one.name === form.formatter);
    if (found === undefined) throw refuse("HOOKS_FORM", "AMC does not find this program on this computer any more. Choose another one.");
    const { script, ...hook } = formatHook(found, workspace);
    return { ...hook, seconds: 30, script: { language: "sh", text: script }, warnings: found.note === null ? [] : [found.note] };
  }
  const { event, runs, seconds } = form, { matcher, warnings } = ownTools(event, form.tools), name = event.replace(/(?!^)([A-Z])/g, "-$1").toLowerCase();
  if (runs.by === "script") return { event, matcher, seconds, name, script: { language: runs.language, text: runs.text.replaceAll("\r\n", "\n").replace(/\n*$/, "\n") }, warnings };
  return { event, matcher, seconds, name, script: null, program: ownProgram(workspace, event, runs.path),
    warnings: [...warnings, "If this program takes its settings from this folder and these can be a program, an AI could write them."] };
}

export interface NewHook {
  /** The hook as a sentence, as it will stand on the page. */
  readonly sentence: string;
  /** What a ready hook is for, as it will stand beside it. */
  readonly why: string | null;
  /** Exactly what AMC writes: the script when there is one, and the hooks file. */
  readonly writes: readonly { readonly path: string; readonly text: string }[];
  /** Files that stand beside them already. The trust covers them too. */
  readonly beside: readonly { readonly path: string; readonly text: string | null }[];
  readonly warnings: readonly string[];
  /** When it counts, and what happens to the chats that are open. */
  readonly counts: string;
  /** The fingerprint of the version that comes out, with every file. */
  readonly mark: string;
}

const BEFORE: Readonly<Partial<Record<HooksState, string>>> = { ...NOT_NOW, none: undefined, works: undefined, off: undefined, waiting: "Look at the hooks that wait first.", changed: "Look at the changed file first." };
function nameFor(taken: ReadonlySet<string>, name: string, ending: string): string {
  for (let number = 1; ; number++) {
    const file = `${name}${number === 1 ? "" : `-${number}`}.${ending}`;
    if (!taken.has(file.toLowerCase())) return file;
  }
}
type HooksFile = { hooks: Record<string, unknown[] | undefined> } & Record<string, unknown>;

/** Why nobody can add a hook here now, or null. */
export function newHookRefusal(workspace: string): string | null {
  const { state } = readHooks(workspace);
  // No hooks yet: the page has not said then that this folder would run none.
  const { status } = hooksComponent(workspace, admitFolderContent(workspace).loaded, loadManagedState());
  return BEFORE[state] ?? (status === "folder-not-trusted" ? NOT_NOW["folder-not-trusted"]! : status === "turned-off-by-floor" ? NOT_NOW["turned-off"]! : null);
}

/** Reads only. The step writes, and it takes the fingerprint that the person saw. */
export function planNewHook(workspace: string, form: HookForm): { readonly shown: NewHook; readonly step: (mark: string) => HookStep<void> } {
  refuseHookDecisions(workspace);
  const root = resolve(workspace), { state } = readHooks(root), before = newHookRefusal(root);
  if (before !== null) throw refuse("HOOKS_NOT_NOW", before);
  const { event, matcher, why, seconds, acceptTruncatedInput, name, script, program, warnings } = made(root, form);
  const bytes = readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes), tree = asSteps(() => hooksTreeReferences(root));
  const own = `${NATIVE_COMMAND_HOOKS_DIR}/`, file = script === null ? null : nameFor(new Set(tree.map(({ rel }) => rel.slice(own.length).split("/")[0]!.toLowerCase())), name, LANGUAGES[script.language]);
  const command = script === null ? [program!] : [script.language, own + file!];
  const now = bytes === null ? { hooks: {} } : JSON.parse(bytes.toString("utf8")) as HooksFile;
  const group = { ...(matcher === "" ? {} : { matcher }), hooks: [{ type: "command", command, ...(seconds === undefined ? {} : { timeout: seconds }), ...(acceptTruncatedInput === undefined ? {} : { acceptTruncatedInput }), ...(why === undefined ? {} : { why }) }] };
  const text = `${JSON.stringify({ ...now, hooks: { ...now.hooks, [event]: [...now.hooks[event] ?? [], group] } }, null, 2)}\n`;
  try { parseNativeCommandHooks(text); if (script !== null) resolveHookProgram(script.language, root); } catch (error) {
    if (error instanceof NativeCommandHookError) throw refuse("HOOKS_FORM", /more than/.test(error.message) ? `A folder can hold ${NATIVE_COMMAND_HOOK_LIMITS.handlers} hooks at most.` : error.message);
    throw refuse("HOOKS_FORM", `AMC did not find ${script!.language} on this computer, and this hook needs it.`);
  }
  if (Buffer.byteLength(text) > NATIVE_COMMAND_HOOK_LIMITS.fileBytes) throw refuse("HOOKS_FORM", "The file with the hooks would get too long.");
  // In the order in which AMC walks the folder.
  const added = script === null ? [] : [{ rel: own + file!, sha256: sha256Hex(script.text) }], at = file === null ? 0 : tree.filter(({ rel }) => rel.slice(own.length).split("/")[0]! < file).length;
  const references = [...tree.slice(0, at), ...added, ...tree.slice(at)], sha256 = sha256Hex(text), mark = commandHookTrustMark(sha256, references);
  const writes = [...(script === null ? [] : [{ path: own + file!, text: script.text }]), { path: NATIVE_COMMAND_HOOKS_REL, text }];
  const run = (): void => {
    const again = loadNativeCommandHooks(root), then = again.status === "absent" ? again.paused?.sha256 : again.status === "trusted" ? again.sha256 : null;
    if (then !== (bytes === null ? undefined : sha256Hex(bytes))) throw changed();
    if (script !== null) writeContained(root, own + file!, script.text, 0o644, "create");
    writeContained(root, NATIVE_COMMAND_HOOKS_REL, text, bytes === null ? 0o644 : statSync(join(root, NATIVE_COMMAND_HOOKS_REL)).mode & 0o777, bytes === null ? "create" : "replace");
    asSteps(() => trustNativeCommandHooks(root, mark));
    houseChanged(workspace, "HOOKS_CHANGED");
  };
  return {
    shown: { sentence: hookSentence({ event, matcher, argv: command }), why: why ?? null, writes, mark, beside: (readHookTexts(root, tree) ?? []).map(one => ({ path: one.path, text: one.text })),
      warnings: [...warnings, ...(now.allOff === true ? ["All hooks are off for now, so this one runs when you switch them on again."] : [])],
      counts: event === "UserPromptSubmit" && script === null ? HOOKS_COUNT : state === "works" && script !== null ? NEW_HOOK_STOPS : NEW_HOOK_WAITS },
    step: read => {
      if (read !== mark) throw refuse("HOOKS_CHANGED", "Something changed since you looked. Look at it again.");
      return { row: { auditType: "HOOKS_DECIDED", payload: { decision: "trust", madeBy: "form", kind: form.kind, mark, files: [{ rel: NATIVE_COMMAND_HOOKS_REL, sha256 }, ...references].map(one => ({ path: one.rel, sha256: one.sha256 })) } }, run };
    }
  };
}
