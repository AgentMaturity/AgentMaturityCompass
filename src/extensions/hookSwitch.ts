import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { readContainedOrNull } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { withJsonWord } from "./jsonWord.js";
import { loadNativeCommandHooks, NATIVE_COMMAND_HOOK_LIMITS, NATIVE_COMMAND_HOOKS_REL, NativeCommandHookError, readHooksFile, trustNativeCommandHooks, type NativeCommandHookEvent, type ParsedHooks } from "./nativeCommandHookConfig.js";

/** One hook by its event and its number there, or all of them. */
export type HookChoice = { readonly event: NativeCommandHookEvent; readonly index: number } | "all";
export interface HookSwitch { readonly before: string; readonly after: string; readonly run: () => void }

/** The version of the hooks file that this machine trusts now, whether its hooks run or are paused. */
export function trustedHooksNow(workspace: string): ParsedHooks | null {
  const load = loadNativeCommandHooks(workspace);
  return load.status === "trusted" ? load : load.status === "absent" ? load.paused ?? null : null;
}

/** The file with this one word written or taken out. A word stands there only while something is off. */
function withWord(text: string, which: HookChoice, off: boolean): string {
  if (which === "all") return withJsonWord(text, [], "allOff", off);
  const { hooks } = JSON.parse(text) as { hooks: Record<string, { hooks: unknown[] }[] | undefined> };
  let left = which.index - 1;
  for (const [number, group] of (hooks[which.event] ?? []).entries()) {
    if (left < group.hooks.length) return withJsonWord(text, ["hooks", which.event, number, "hooks", left], "off", off);
    left -= group.hooks.length;
  }
  throw new NativeCommandHookError("HOOK_UNKNOWN", "This hook does not stand in the file.");
}

/**
 * Plans the switch, reading only. `run` changes the one word and then trusts the new version. Between the two writes the
 * file is one that nobody trusts, so a failure there refuses calls and lets none through. Only a version that is trusted
 * at that moment is changed: whoever writes the word by hand gets an untrusted file and switches nothing off.
 */
export function planHookSwitch(workspace: string, which: HookChoice, off: boolean): HookSwitch {
  const root = resolve(workspace), now = trustedHooksNow(root);
  const bytes = now === null ? null : readContainedOrNull(root, NATIVE_COMMAND_HOOKS_REL, NATIVE_COMMAND_HOOK_LIMITS.fileBytes);
  if (now === null || bytes === null || sha256Hex(bytes) !== now.sha256) throw new NativeCommandHookError("HOOKS_UNTRUSTED", "Look at the file first. Only hooks that you trust can be switched.");
  const next = withWord(bytes.toString("utf8"), which, off);
  if (Buffer.byteLength(next) > NATIVE_COMMAND_HOOK_LIMITS.fileBytes) throw new NativeCommandHookError("HOOKS_FORM", "The file with the hooks would get too long. Nothing was changed.");
  const { mark } = readHooksFile(root, Buffer.from(next));
  return { before: now.mark, after: mark, run: () => {
    if (trustedHooksNow(root)?.mark !== now.mark) throw new NativeCommandHookError("HOOKS_UNTRUSTED", "The file changed. Look at it again.");
    const path = join(root, NATIVE_COMMAND_HOOKS_REL);
    writeFileAtomic(path, next, statSync(path).mode & 0o777);
    trustNativeCommandHooks(root, mark);
  } };
}
