import { basename, resolve } from "node:path";
import { z } from "zod";
import { strangeTools } from "../skills/claudeToolNames.js";
import type { StepRefusal } from "../studio/localOwner.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { readHooks } from "./hookDesk.js";
import { lineScript, lookForHooks, type TakenHook } from "./hookImport.js";
import { refuse, refuseHookDecisions, type HookStep } from "./hookSteps.js";
import { toShow, type Shown } from "./hookTexts.js";
import { hookSentence } from "./hookWords.js";
import { keepImport, newHookRefusal, planHookFiles, type HookWrites } from "./hookWrite.js";
import { hookArgvRefusal, outsideHookWorkspace, resolveHookProgram } from "./nativeCommandHookArgv.js";
import { NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOK_LIMITS, NATIVE_COMMAND_HOOKS_DIR, NATIVE_COMMAND_HOOKS_REL, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";
import { openPersonHooks } from "./personHooks.js";
import { formatHook, formattersHere, keepAwayHook } from "./readyHooks.js";
import { HOOKS_COUNT, MY_HOOK_STOPS, NEW_HOOK_STOPS, NEW_HOOK_WAITS } from "./whenItCounts.js";

/**
 * A new hook by a form (docs/NATIVE_HOOKS.md). The browser sends the choices and nothing else. AMC makes the script and the
 * hooks file from them, shows both, and makes them once more when the person says yes: the fingerprint of what they read
 * has to come out again (hookWrite.ts writes them). Hooks of Claude Code and Codex go the same way (hookImport.ts).
 */
const LANGUAGES: Readonly<Record<"sh" | "node" | "python3", string>> = { sh: "sh", node: "js", python3: "py" };
export const hookFormBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("format"), formatter: z.string().min(1).max(40) }),
  z.strictObject({ kind: z.literal("keep"), names: z.array(z.string().max(200)).min(1).max(20) }),
  z.strictObject({ kind: z.literal("import"), ids: z.array(z.string().regex(/^[a-f0-9]{16}$/)).min(1).max(NATIVE_COMMAND_HOOK_LIMITS.handlers) }),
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

const dashed = (event: string): string => event.replace(/(?!^)([A-Z])/g, "-$1").toLowerCase();
function made(workspace: string, form: Exclude<HookForm, { kind: "import" }>, mine: boolean): Made {
  if (form.kind === "keep") {
    const { script, ...hook } = keepAwayHook(keepNames(form.names));
    // The names of the files arrive whole, however long the text is that goes into them; a command that is too long is refused by the script.
    return { ...hook, acceptTruncatedInput: true, why: hook.why.length > 500 ? `${hook.why.slice(0, 497)}...` : hook.why, script: { language: "sh", text: script }, warnings: [KEEP_LIMIT] };
  }
  if (form.kind === "format") {
    const found = formattersHere(workspace).find(one => one.name === form.formatter);
    if (found === undefined || (mine && found.path.includes("/node_modules/"))) throw refuse("HOOKS_FORM", found !== undefined ? "This program belongs to one project, so it cannot serve all folders. Choose one that stands on its own." : "AMC does not find this program on this computer any more. Choose another one.");
    const { script, ...hook } = formatHook(found, workspace);
    return { ...hook, seconds: 30, script: { language: "sh", text: script }, warnings: found.note === null ? [] : [found.note] };
  }
  const { event, runs, seconds } = form, { matcher, warnings } = ownTools(event, form.tools), name = dashed(event);
  if (runs.by === "script") return { event, matcher, seconds, name, script: { language: runs.language, text: runs.text.replaceAll("\r\n", "\n").replace(/\n*$/, "\n") }, warnings };
  return { event, matcher, seconds, name, script: null, program: ownProgram(workspace, event, runs.path),
    warnings: [...warnings, "If this program takes its settings from this folder and these can be a program, an AI could write them."] };
}

export interface NewHook {
  /** The hook as a sentence, as it will stand on the page. */
  readonly sentence: string;
  /** What a ready hook is for, as it will stand beside it. */
  readonly why: string | null;
  /** Exactly what AMC writes: the scripts, and the hooks file. */
  readonly writes: readonly Shown<HookWrites["writes"][number] & { readonly bytes: number }>[];
  /** Files that stand beside them already. The trust covers them too. */
  readonly beside: readonly Shown<HookWrites["beside"][number]>[];
  readonly warnings: readonly string[];
  /** When it counts, and what happens to the chats that are open. */
  readonly counts: string;
  /** The fingerprint of the version that comes out, with every file. */
  readonly mark: string;
}

/** What each form comes to: the files, what is said about them, and the row that a yes leaves. */
interface Planned { readonly files: HookWrites; readonly sentence: string; readonly why: string | null; readonly warnings: readonly string[]; readonly atOnce: boolean; readonly row: HookStep<void>["row"]; readonly after?: () => void }

function planOwn(root: string, form: Exclude<HookForm, { kind: "import" }>, workspace: string): Planned {
  const { event, matcher, why, seconds, acceptTruncatedInput, name, script, program, warnings } = made(workspace, form, resolve(root) !== workspace);
  let command: readonly string[] = [];
  const files = planHookFiles(root, free => {
    const path = script === null ? null : free(name, `.${LANGUAGES[script.language]}`);
    command = script === null ? [program!] : [script.language, path!];
    return { scripts: script === null ? [] : [{ path: path!, text: script.text }], groups: [{ event, group: { ...(matcher === "" ? {} : { matcher }), hooks: [{ type: "command", command, ...(seconds === undefined ? {} : { timeout: seconds }),
      ...(acceptTruncatedInput === undefined ? {} : { acceptTruncatedInput }), ...(why === undefined ? {} : { why }) }] } }] };
  });
  return { files, sentence: hookSentence({ event, matcher, argv: command }), why: why ?? null, warnings, atOnce: event === "UserPromptSubmit" && script === null,
    row: { auditType: "HOOKS_DECIDED", payload: { decision: "trust", madeBy: "form", kind: form.kind, mark: files.mark, files: files.files } } };
}

function planImport(root: string, ids: readonly string[]): Planned {
  const { finds, takes } = lookForHooks(root), chosen = [...new Set(ids)].map(id => takes.get(id));
  if (chosen.some(one => one === undefined)) throw refuse("HOOKS_CHANGED", "The hooks over there changed since you looked. Look at them again.");
  const taken = chosen as readonly TakenHook[], lines: string[] = [], before = readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes)?.toString("utf8") ?? null;
  const files = planHookFiles(root, free => {
    const scripts: { path: string; text: string }[] = [];
    const place = (file: string, text: string): string => {
      const same = scripts.find(one => one.text === text);
      if (same !== undefined) return same.path;
      const [, name, ending] = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/.exec(file.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "")) ?? [], path = free(name || "script", ending ?? "");
      scripts.push({ path, text });
      return path;
    };
    const groups = taken.map(one => {
      const names = one.copies.map(copy => basename(place(copy.name, copy.text))), program = one.found.program === "Codex" ? "codex" : "claude";
      const path = place(`from-${program}-${dashed(one.event)}.sh`, lineScript(one, names));
      lines.push(basename(path));
      return { event: one.event, group: { ...(one.matcher === "" ? {} : { matcher: one.matcher }), hooks: [{ type: "command", command: ["sh", path], timeout: one.seconds, speaks: one.found.program === "Codex" ? "codex" : "claude-code", source: `${one.found.program}, ${one.found.place}` }] } };
    });
    return { groups, scripts };
  });
  const many = taken.length === 1 ? "1 hook" : `${taken.length} hooks`, guards = taken.some(one => NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(one.event));
  return { files, sentence: `AMC takes over ${many}. ${taken.length === 1 ? "It counts" : "They count"} in this folder only, and ${taken.length === 1 ? "the one" : "the ones"} over there ${taken.length === 1 ? "stays as it is" : "stay as they are"}.`, why: null, atOnce: false,
    warnings: [...new Set([...taken.flatMap((one, at) => one.found.notes.map(note => taken.length === 1 ? note : `${lines[at]}: ${note}`)), ...(guards ? ["AMC could not check that it still refuses. Give your AI an action that it should refuse, and look.", "In AMC a program that ends with a mistake refuses the action too."] : []),
      "An older AMC cannot read this hooks file. It then refuses every action in the folder."])],
    row: { auditType: "HOOKS_IMPORTED", payload: { mark: files.mark, hooks: taken.map(one => ({ from: one.found.program, place: one.found.place, event: one.event })), stayed: finds.hooks.length - taken.length, files: files.files } },
    after: () => { keepImport(root, before, files, taken.length); } };
}

/** Reads only. The step writes, and it takes the fingerprint that the person saw. */
export function planNewHook(workspace: string, form: HookForm, mine = false): { readonly shown: NewHook; readonly step: (mark: string) => HookStep<void> } {
  refuseHookDecisions(workspace);
  if (mine && form.kind === "import") throw refuse("HOOKS_FORM", "Hooks of another program can be taken over into one folder only.");
  const root = mine ? openPersonHooks() : resolve(workspace), { state } = readHooks(root), before = newHookRefusal(root);
  if (before !== null) throw refuse("HOOKS_NOT_NOW", before);
  const { files, sentence, why, warnings, atOnce, row, after } = form.kind === "import" ? planImport(root, form.ids) : planOwn(root, form, resolve(workspace)), { writes, beside, mark, allOff, run } = files;
  return {
    shown: { sentence, why, writes: writes.map(one => toShow({ ...one, bytes: Buffer.byteLength(one.text) })), beside: beside.map(toShow), mark, warnings: [...warnings, ...(allOff ? ["All hooks are off for now, so this one runs when you switch them on again."] : [])],
      counts: atOnce ? HOOKS_COUNT : state === "works" && writes.length > 1 ? mine ? MY_HOOK_STOPS : NEW_HOOK_STOPS : NEW_HOOK_WAITS },
    step: read => {
      if (read !== mark) throw refuse("HOOKS_CHANGED", "Something changed since you looked. Look at it again.");
      return { row, run: () => { run(); after?.(); } };
    }
  };
}
