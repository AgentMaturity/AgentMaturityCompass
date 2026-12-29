import { readHooksHere } from "./hookDesk.js";
import { lookForHooks, type FoundHook } from "./hookImport.js";

/**
 * The hooks that a person has in Claude Code or Codex for this folder, and that nobody took over. They do nothing in AMC,
 * and a person may count on one that refuses something. A copy names its place and its moment in its first line (`lineScript`).
 */
export function hooksLeftThere(workspace: string): { readonly left: readonly FoundHook[]; readonly taken: number } {
  const { hooks } = lookForHooks(workspace).finds;
  if (hooks.length === 0) return { left: [], taken: 0 };
  const { files, mine } = readHooksHere(workspace), copies = [...files, ...mine.files].map(({ text }) => text ?? "");
  const left = hooks.filter(({ program, place, event, line }) => line === null || !copies.some(text => text.startsWith(`# From ${program}, ${place}, ${event}.`)));
  return { left, taken: hooks.length - left.length };
}

/** One line for the start of a chat, or none. */
export function hooksNote(workspace: string): readonly string[] {
  let count: number, programs: string;
  try { const { left } = hooksLeftThere(workspace); count = left.length; programs = [...new Set(left.map(({ program }) => program))].join(" and "); } catch { return []; } // a chat starts without this line
  return count === 0 ? [] : [`${count === 1 ? `1 hook of ${programs} does` : `${count} hooks of ${programs} do`} not run in AMC. To see ${count === 1 ? "it" : "them"} and take ${count === 1 ? "it" : "them"} over: amc bring`];
}
