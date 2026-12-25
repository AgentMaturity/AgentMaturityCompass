/** One change of the signed fence around commands: the same in the YAML file, with its notes, and in the list that AMC compares it with. */
import { fenceFields } from "../sandbox/fenceFields.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { canonicalize } from "../utils/json.js";
import { ListRefusal, type ListEdit } from "./listChange.js";

export type Fence = NonNullable<ToolDefinition["nativeSandbox"]>;
const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);

/** The signed fence of the line for commands. Without one a limit would hold nothing. */
export function fenceOf(now: ToolsConfig): { readonly at: number; readonly fence: Fence } {
  const at = now.tools.allowedTools.findIndex(({ name }) => name === "bash"), fence = now.tools.allowedTools[at]?.nativeSandbox;
  if (fence === undefined) throw no("Commands are off in this folder. An owner switches them on first, on the page What an AI may do.");
  if (fence.remote !== undefined) throw no("Commands do not run in the fence of this computer here, so this cannot change.");
  return { at, fence };
}

/** `change` gives the new fence. A key with the value undefined goes away. */
export const editFence = (change: (fence: Fence) => { readonly [Key in keyof Fence]?: Fence[Key] | undefined }, nothing: string): ListEdit => (document, now) => {
  const { at, fence } = fenceOf(now), place = ["tools", "allowedTools", at, "nativeSandbox"];
  const next = Object.fromEntries(Object.entries({ ...fence, ...change(fence) }).filter(([, value]) => value !== undefined)) as Fence;
  if (canonicalize(next) === canonicalize(fence)) throw new ListRefusal("NOTHING_TO_CHANGE", nothing);
  for (const key of new Set([...Object.keys(fence), ...Object.keys(next)]) as Set<keyof Fence>) {
    if (next[key] === undefined) document.deleteIn([...place, key]);
    else if (fence[key] === undefined || canonicalize(next[key]) !== canonicalize(fence[key])) document.setIn([...place, key], document.createNode(JSON.parse(JSON.stringify(next[key]))));
  }
  // An AMC from before would leave these fields open, so the file says a version that it refuses.
  const version = Object.keys(fenceFields).some((key) => key in next) ? 4 : now.tools.version;
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...now.tools, version, allowedTools: now.tools.allowedTools.map((tool, index) => index === at ? { ...tool, nativeSandbox: next } : tool) } };
};
