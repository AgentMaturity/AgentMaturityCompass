/** The changes of the signed list, the newest first, and the way back to the list after one of them. */
import { listVerifiedUsers } from "../auth/authApi.js";
import { startingToolsConfig } from "../setup/startingRules.js";
import { defaultToolsConfig, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { canonicalize } from "../utils/json.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { listBytes, listRows, parseList } from "./listRows.js";
import { byName } from "./ruleWords.js";
import { OWN_TOOLS } from "./toolSwitch.js";

export const LIST_GONE = "AMC does not have this list any more.", COUNTS_NOW = "This list counts now.";
export interface EarlierList {
  readonly digest: string;
  /** When and by whom. Null: the list before the oldest change that AMC shows. */
  readonly at: number | null;
  readonly who: string | null;
  readonly words: readonly string[];
  /** Why an owner cannot put it back, or null. */
  readonly why: string | null;
}

const KNOWN: ReadonlySet<string> = new Set([...OWN_TOOLS.keys(), ...[defaultToolsConfig(), startingToolsConfig()].flatMap((list) => list.tools.allowedTools.map(({ name }) => name))]);

/** Why this list cannot come back, or null. Tools of a connected program come only through Connections, where an owner looks at the program. */
function whyNot(then: ToolsConfig, now: ToolsConfig): string | null {
  const here = byName(now);
  for (const tool of then.tools.allowedTools) {
    const same = here.get(tool.name);
    if (tool.context?.kind === "mcp") {
      if (same === undefined || canonicalize(same) !== canonicalize(tool)) return `This list names a tool that AMC does not have now, or has in another version: ${tool.name}. Tool programs change in Connections.`;
    } else if (same === undefined && !KNOWN.has(tool.name)) return `This list names a tool that AMC does not have now: ${tool.name}.`;
  }
  return null;
}

function earlier(workspace: string, digest: string): { readonly bytes: Buffer; readonly list: ToolsConfig } | null {
  try { const bytes = listBytes(workspace, digest); return { bytes, list: parseList(bytes) }; } catch { return null; } // the copy is gone, changed, or not readable
}

/** Throws when a signed row does not verify. */
export function earlierRules(workspace: string): EarlierList[] {
  const { config, digestSha256 } = loadVerifiedToolsConfigSnapshot(workspace), rows = listRows(workspace), oldest = rows.at(-1);
  let names: ReadonlyMap<string, string>;
  try { names = new Map(listVerifiedUsers(workspace).users.map(({ userId, username }) => [userId, username])); } catch { names = new Map(); }
  const known = new Map<string, string | null>();
  const why = (digest: string): string | null => {
    if (digest === digestSha256) return COUNTS_NOW;
    if (!known.has(digest)) { const kept = earlier(workspace, digest); known.set(digest, kept === null || config === null ? LIST_GONE : whyNot(kept.list, config)); }
    return known.get(digest)!;
  };
  return [...rows.map(({ at, ownerId, digest, words }) => ({ digest, at, who: ownerId === THIS_COMPUTER ? "in the terminal of this computer" : names.get(ownerId) ?? null, words, why: why(digest) })),
    ...(oldest === undefined ? [] : [{ digest: oldest.previous, at: null, who: null, words: ["The list before these changes."], why: why(oldest.previous) }])];
}

/** The change for `changeList`: the bytes of an earlier list, as they were. Only a list that a signed row names can come back. */
export const putBack = (workspace: string, digest: string): ListEdit => (_document, now) => {
  const named = listRows(workspace).some((row) => row.digest === digest || row.previous === digest), kept = named ? earlier(workspace, digest) : null;
  if (kept === null) throw new ListRefusal("NOT_POSSIBLE", LIST_GONE);
  const why = whyNot(kept.list, now);
  if (why !== null) throw new ListRefusal("NOT_POSSIBLE", why);
  return kept.bytes;
};
