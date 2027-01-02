import { resolve } from "node:path";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { parsePatch } from "../tools/builtin/applyPatchParse.js";
import { insideWorkspace } from "../tools/builtin/workspacePath.js";
import { commandHookMatches, type NativeCommandHookHandler } from "./nativeCommandHookConfig.js";

/**
 * What a hook gets that was written for Claude Code or Codex (`"speaks"` in the hooks file). Such a script compares
 * the name of a tool with `Bash` or `Write` and reads `file_path`. With AMC's own words a guard would look away and let
 * everything through, so it gets both: the names it knows, and AMC's name of the tool in `amc_tool_name`.
 */
const IN_CLAUDE_CODE: Readonly<Record<string, string>> = {
  "fs.read": "Read", "fs.write": "Write", "fs.edit": "Edit", bash: "Bash", job_start: "Bash", grep: "Grep", glob: "Glob", ls: "LS", web_fetch: "WebFetch", web_search: "WebSearch",
  delegate: "Task", "skill.load": "Skill", todo: "TodoWrite", ask_user: "AskUserQuestion", plan_exit: "ExitPlanMode", job_output: "BashOutput", job_kill: "KillShell"
};
type Words = Record<string, unknown>;
const text = (value: unknown): string => typeof value === "string" ? value : "";
/** Claude Code names whole paths. The place that the tool would open, so that a link does not hide a file. */
function placeOf(workspace: string, path: string): string {
  try { return resolve(workspace, insideWorkspace(workspace, path).rel); } catch { return resolve(workspace, path); }
}

function editWords(input: Words): Words {
  if (!Array.isArray(input.edits)) return { old_string: text(input.find), new_string: text(input.replace), replace_all: input.replaceAll === true };
  // Several edits at once: a guard that reads one text gets all of them in it.
  const edits = (input.edits as Words[]).map(one => ({ old_string: text(one.find), new_string: text(one.replace), replace_all: one.replaceAll === true }));
  return { edits, old_string: edits.map(one => one.old_string).join("\n"), new_string: edits.map(one => one.new_string).join("\n"), replace_all: edits.some(one => one.replace_all) };
}

/** One input for each file of a patch, because a script for Claude Code knows no patch: a guard has to see every file. */
function patchInputs(input: Words, patch: string, workspace: string, matcher: string): readonly Words[] {
  const writes = commandHookMatches(matcher, "fs.write"), edits = commandHookMatches(matcher, "fs.edit") || !writes;
  const one = (path: string, before: string, after: string, isNew: boolean): Words => ({ ...input, amc_tool_name: "apply_patch", tool_name: edits && !(isNew && writes) ? "Edit" : "Write",
    tool_input: { file_path: placeOf(workspace, path), old_string: before, new_string: after, content: after, replace_all: false } });
  return parsePatch(patch).flatMap((part): Words[] => {
    if (part.kind === "add") return [one(part.path, "", part.lines.join("\n"), true)];
    if (part.kind === "delete") return [one(part.path, "", "", false)];
    const lines = part.hunks.flatMap(hunk => hunk.lines), side = (gone: string): string => lines.filter(({ op }) => op !== gone).map(line => line.text).join("\n");
    return [part.path, ...(part.moveTo === null ? [] : [part.moveTo])].map(path => one(path, side("+"), side("-"), false));
  });
}

const marked = (sign: string, value: string): string => value === "" ? "" : value.split("\n").map(line => `${sign}${line}\n`).join("");
/** Codex changes files by patches only, so its hooks get every change as one, in `command`. */
function asPatch(name: string, fields: Words): string | null {
  if (name === "apply_patch") return text(fields.patch);
  if (name === "fs.write") return `*** Begin Patch\n*** Add File: ${text(fields.path)}\n${marked("+", text(fields.content))}*** End Patch`;
  if (name !== "fs.edit") return null;
  const { old_string: before, new_string: after } = editWords(fields);
  return `*** Begin Patch\n*** Update File: ${text(fields.path)}\n@@\n${marked("-", text(before))}${marked("+", text(after))}*** End Patch`;
}

/** The inputs for this hook, one after the other. It throws when a patch cannot be read. `files`: what the call names, by whole paths (hookFiles.ts). */
export function inputsFor(handler: NativeCommandHookHandler, input: Words, workspace: string, files?: readonly string[]): readonly Words[] {
  if (handler.speaks === undefined || typeof input.tool_name !== "string") return [input];
  const name = input.tool_name, own = input.tool_input, named = { ...input, tool_name: IN_CLAUDE_CODE[name] ?? name, amc_tool_name: name };
  if (own === null || typeof own !== "object") return [named];
  const fields = own as Words;
  if (handler.speaks === "codex") {
    const patch = asPatch(name, fields);
    return [patch === null ? named : { ...named, tool_name: "apply_patch", tool_input: { ...fields, command: patch } }];
  }
  if (name === FOLDER_TOOL) { // Claude Code reads and searches with the same two tools in every folder
    const place = files?.[0]?.replace("/./", "/") ?? text(fields.file), looks = typeof fields.search === "string";
    return [{ ...named, tool_name: looks ? "Grep" : "Read", tool_input: { ...fields, ...(looks ? { pattern: fields.search, path: place } : { file_path: place }) } }];
  }
  if (name === "apply_patch" && typeof fields.patch === "string") return patchInputs(input, fields.patch, workspace, handler.matcher);
  return [{ ...named, tool_input: { ...fields,
    ...(["fs.read", "fs.write", "fs.edit"].includes(name) && typeof fields.path === "string" ? { file_path: placeOf(workspace, fields.path) } : {}), ...(name === "fs.edit" ? editWords(fields) : {}) } }];
}
