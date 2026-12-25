/** What an owner sets for all commands of this folder: the home folder, how long one runs, how many programs it starts. And keys in written files. */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { USUAL_TIMES } from "../sandbox/fenceFields.js";
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import { within } from "../sandbox/writeGrant.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { editFence, type Fence } from "./fenceEdit.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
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
  /** AMC refuses to write what looks like a key into a file. */
  readonly keys: "refused" | "open";
}
const numbersOf = (fence: Fence): NonNullable<FenceLimitsView["numbers"]> => ({ ...USUAL_TIMES, ...fence.times, programs: fence.maxProcesses ?? DEFAULT_MAX_PROCESSES });
export function fenceLimitsView(list: ToolsConfig, platform = process.platform): FenceLimitsView {
  const fence = byName(list).get("bash")?.nativeSandbox, here = fence !== undefined && fence.remote === undefined;
  return { home: !here || platform !== "darwin" ? null : fence.homeReading === "closed" ? "closed" : "open", numbers: here ? numbersOf(fence) : null,
    afterWeb: here ? { asks: fence.afterWeb !== "usual", closes: fence.sitesAfterWeb === "closed" } : null, keys: list.tools.contentGuard?.secrets === "refuse" ? "refused" : "open" };
}

export type FenceLimitEdit = { readonly home: "closed" | "open" } | { readonly afterWeb: { readonly asks: boolean; readonly closes: boolean } } | { readonly numbers: { readonly usual: number; readonly longest: number; readonly programs: number } };
export function editFenceLimits(workspace: string, edit: FenceLimitEdit, platform = process.platform): ListEdit {
  if ("home" in edit) {
    if (platform !== "darwin") throw no("On Linux commands never read the rest of your home folder.");
    if (edit.home === "closed" && within(real(workspace), real(homedir()))) throw no("This folder is your home folder, so AMC cannot close it for commands. Work in a folder of its own.");
    return editFence(() => ({ homeReading: edit.home === "closed" ? "closed" : undefined }), "This is so already.");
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

/** The guard looks at what an AI writes with its file tools (writeContentGuard in src/tools/guards/policyGuards.ts). */
export const editKeysInFiles = (refuse: boolean): ListEdit => (document, now) => {
  if ((now.tools.contentGuard !== undefined) === refuse) throw new ListRefusal("NOTHING_TO_CHANGE", "This is so already.");
  const { contentGuard: _was, ...tools } = now.tools, version = refuse && tools.version < 3 ? 3 : tools.version;
  if (refuse) document.setIn(["tools", "contentGuard"], document.createNode({ secrets: "refuse" })); else document.deleteIn(["tools", "contentGuard"]);
  if (version !== tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...tools, version, ...(refuse ? { contentGuard: { secrets: "refuse" as const } } : {}) } };
};
