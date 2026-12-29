import { sha256Hex } from "../utils/hash.js";
import { readHooksHere } from "./hookDesk.js";
import { isCopyOf, lookForHooks, type FoundHook } from "./hookImport.js";

/**
 * The hooks that a person has in Claude Code or Codex for this folder, and that nobody took over. They do nothing in AMC,
 * and a person may count on one that refuses something.
 */
export function hooksLeftThere(workspace: string): { readonly left: readonly FoundHook[]; readonly taken: number } {
  const { finds: { hooks }, takes } = lookForHooks(workspace);
  if (hooks.length === 0) return { left: [], taken: 0 };
  // A copy for all folders counts where the hooks of the person run. In another folder it does nothing, so the hook is still to be taken over there.
  const { files, mine } = readHooksHere(workspace), copies = [...files, ...(mine.here && mine.leftOut === null ? mine.files : [])];
  const taken = (id: string): boolean => {
    const hook = takes.get(id);
    return hook !== undefined && copies.some(({ text }) => isCopyOf(hook, text ?? "")) && hook.copies.every(({ text }) => copies.some(({ sha256 }) => sha256 === sha256Hex(text)));
  };
  const left = hooks.filter(({ id }) => !taken(id));
  return { left, taken: hooks.length - left.length };
}

/** One line for the start of a chat, or none. */
export function hooksNote(workspace: string): readonly string[] {
  let count: number, programs: string;
  try { const { left } = hooksLeftThere(workspace); count = left.length; programs = [...new Set(left.map(({ program }) => program))].join(" and "); } catch { return []; } // a chat starts without this line
  return count === 0 ? [] : [`${count === 1 ? `1 hook of ${programs} does` : `${count} hooks of ${programs} do`} not run in AMC. To see ${count === 1 ? "it" : "them"} and take ${count === 1 ? "it" : "them"} over: amc bring`];
}
