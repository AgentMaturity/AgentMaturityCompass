/** What an owner sets for all commands of this folder: the home folder, how long one runs, how many programs it starts. And keys in written files. */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { commandValues, nameRefusal } from "../sandbox/commandNames.js";
import { USUAL_TIMES } from "../sandbox/fenceFields.js";
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import { TOOL_HOME_NAMES } from "../sandbox/toolHomes.js";
import { within } from "../sandbox/writeGrant.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { editFence, type Fence } from "./fenceEdit.js";
import { ListRefusal, type ListChangeInput, type ListEdit } from "./listChange.js";
import { byName } from "./ruleWords.js";

const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

export interface FenceLimitsView {
  /** "closed": commands read this folder and the tools, and nothing else of the home folder. Null where the switch would change nothing. */
  readonly home: "closed" | "open" | null;
  /** In minutes: the time without a word of the AI, and the longest. Null: commands are off, or run somewhere else. */
  readonly numbers: { readonly usual: number; readonly longest: number; readonly programs: number } | null;
  /** After a chat read something from the web: whether commands ask again, and whether they reach no web site any more. Null: commands are off, or run somewhere else. */
  readonly afterWeb: { readonly asks: boolean; readonly closes: boolean } | null;
  /** Names of the environment that commands get, and whether AMC has a value for each where it runs now. Never the value. Null: commands are off, or run somewhere else. */
  readonly names: readonly { readonly name: string; readonly set: boolean }[] | null;
  /** AMC refuses to write what looks like a key into a file. */
  readonly keys: "refused" | "open";
}
const numbersOf = (fence: Fence): NonNullable<FenceLimitsView["numbers"]> => ({ ...USUAL_TIMES, ...fence.times, programs: fence.maxProcesses ?? DEFAULT_MAX_PROCESSES });
export function fenceLimitsView(list: ToolsConfig, platform = process.platform): FenceLimitsView {
  const fence = byName(list).get("bash")?.nativeSandbox, here = fence !== undefined && fence.remote === undefined, values = commandValues(fence?.environmentNames);
  return { home: !here || platform !== "darwin" ? null : fence.homeReading === "closed" ? "closed" : "open", numbers: here ? numbersOf(fence) : null,
    afterWeb: here ? { asks: fence.afterWeb !== "usual", closes: fence.sitesAfterWeb === "closed" } : null,
    names: here ? (fence.environmentNames ?? []).map((name) => ({ name, set: Object.hasOwn(values, name) })) : null, keys: list.tools.contentGuard?.secrets === "refuse" ? "refused" : "open" };
}

/** Of these names, the ones that commands of this folder do not get. None where they run without a fence of this computer. */
export function notGiven(workspace: string, names: readonly string[]): readonly string[] {
  if (names.length === 0) return [];
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), given = signatureValid && config !== null ? fenceLimitsView(config).names : null;
  return given === null ? [] : names.filter((name) => !TOOL_HOME_NAMES.includes(name) && !given.some((one) => one.name === name));
}

export type FenceLimitEdit = { readonly home: "closed" | "open" } | { readonly name: string; readonly on: boolean } | { readonly afterWeb: { readonly asks: boolean; readonly closes: boolean } } | { readonly numbers: { readonly usual: number; readonly longest: number; readonly programs: number } };
export function editFenceLimits(workspace: string, edit: FenceLimitEdit, platform = process.platform): ListEdit {
  if ("home" in edit) {
    if (platform !== "darwin") throw no("On Linux commands never read the rest of your home folder.");
    if (edit.home === "closed" && within(real(workspace), real(homedir()))) throw no("This folder is your home folder, so AMC cannot close it for commands. Work in a folder of its own.");
    return editFence(() => ({ homeReading: edit.home === "closed" ? "closed" : undefined }), "This is so already.");
  }
  if ("name" in edit) {
    const name = edit.name.trim(), refusal = edit.on ? nameRefusal(name) : null;
    if (refusal !== null) throw no(refusal);
    return editFence(({ environmentNames: now = [] }) => {
      if (edit.on && !now.includes(name) && now.length >= 32) throw no("Commands get 32 names at most. Take one away first.");
      const next = [...now.filter((one) => one !== name), ...(edit.on ? [name] : [])].sort();
      return { environmentNames: next.length === 0 ? undefined : next };
    }, edit.on ? "Commands get this name already." : "Commands do not get this name.");
  }
  if ("afterWeb" in edit) return editFence(() => ({ afterWeb: edit.afterWeb.asks ? undefined : "usual", sitesAfterWeb: edit.afterWeb.closes ? "closed" : undefined }), "This is so already.");
  const { usual, longest, programs } = edit.numbers;
  if (usual > longest) throw no("The usual time must not be higher than the longest time.");
  return editFence((fence) => {
    const now = numbersOf(fence);
    // A number that stays is not written, so AMC's own one still counts there.
    return { ...(now.usual === usual && now.longest === longest ? {} : { times: { usual, longest } }), ...(now.programs === programs ? {} : { maxProcesses: programs }) };
  }, "The numbers are so already.");
}

/** What the owner reads beside a new name that has no value where AMC runs now. */
export const aboutNames: NonNullable<ListChangeInput["tried"]> = (before, after) => {
  const had = fenceLimitsView(before).names ?? [], missing = (fenceLimitsView(after).names ?? []).filter(({ name, set }) => !set && !had.some((one) => one.name === name)).map(({ name }) => name);
  return missing.length === 0 ? null : `AMC has no value for ${missing.join(", ")} now. Set it where you start AMC, then start AMC again.`;
};

/** The guard looks at what an AI writes with its file tools (writeContentGuard in src/tools/guards/policyGuards.ts). */
export const editKeysInFiles = (refuse: boolean): ListEdit => (document, now) => {
  if ((now.tools.contentGuard !== undefined) === refuse) throw new ListRefusal("NOTHING_TO_CHANGE", "This is so already.");
  const { contentGuard: _was, ...tools } = now.tools, version = refuse && tools.version < 3 ? 3 : tools.version;
  if (refuse) document.setIn(["tools", "contentGuard"], document.createNode({ secrets: "refuse" })); else document.deleteIn(["tools", "contentGuard"]);
  if (version !== tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...tools, version, ...(refuse ? { contentGuard: { secrets: "refuse" as const } } : {}) } };
};
