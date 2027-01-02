/**
 * Whether a chat that began under one signed list of tools can go on under a newer one. It can when only this changed: more
 * files are closed for the file tools, the text search or commands, more commands always ask or never run, commands may
 * reach more web sites, and which commands run without a question. Tools, folders, the rest of the fence and everything
 * else have to be the same, or the chat stays bound to its own list. These rules are read from the signed list before each
 * call in any case.
 */
import { readContained } from "../utils/containedFs.js";
import { join } from "node:path";
import YAML from "yaml";
import { closesFiles } from "../rules/keptNames.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "./toolsSchema.js";
import { loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "./toolhubValidators.js";

/** Where AMC keeps an earlier version of a rules file when it signs a new one. The name is the fingerprint of the bytes. */
const copyName = (digest: string): string => `.amc/rule-copies/${digest}.yaml`;
export const rulesCopyPath = (workspace: string, digest: string): string => join(workspace, copyName(digest));

const isBash = ({ name, context }: ToolDefinition): boolean => name === "bash" && context?.kind !== "mcp";
const without = <T extends object>(name: string, left: T): Record<string, T> => Object.keys(left).length > 0 ? { [name]: left } : {};
/** The list without those rules. An example only tests a rule, and the version says which AMC can read the file. */
const rest = (list: ToolsConfig): string => canonicalize({ ...list, tools: { ...list.tools, version: 0, allowedTools: list.tools.allowedTools.map((tool) => {
  if (closesFiles(tool)) { const { deny, ...others } = tool, { paths: _closed, ...more } = deny ?? {}; return { ...others, ...without("deny", more) }; }
  if (!isBash(tool)) return tool;
  const { questions: { skip: _skip, always: _always, looking: _looking, ...questions } = {}, ruleExamples: _examples, deny, nativeSandbox, ...others } = tool, { argvRegexDenylist: _never, ...closed } = deny ?? {}, { hiddenNames: _hidden, egress: { allowHosts: _sites, ...egress } = {}, ...fence } = nativeSandbox ?? {};
  return { ...others, questions, ...(nativeSandbox === undefined ? {} : { nativeSandbox: { ...fence, egress } }), ...without("deny", closed) };
}) } });
const keeps = (before: readonly string[] = [], after: readonly string[] = []): boolean => before.every((one) => after.includes(one));

/** Whether only those rules differ, and nothing that always asked, never ran or was closed is free now, and no web site was taken away. */
export const onlyQuestionsDiffer = (before: ToolsConfig, after: ToolsConfig): boolean => rest(before) === rest(after)
  && before.tools.allowedTools.every((was, at) => { // the same tools in the same order, or the rest would differ
    const is = after.tools.allowedTools[at]!;
    return keeps(was.deny?.paths, is.deny?.paths) && keeps(was.deny?.argvRegexDenylist, is.deny?.argvRegexDenylist) && keeps(was.questions?.always, is.questions?.always)
      && keeps(was.nativeSandbox?.hiddenNames, is.nativeSandbox?.hiddenNames) && keeps(was.nativeSandbox?.egress?.allowHosts, is.nativeSandbox?.egress?.allowHosts);
  });

/** The earlier list with this fingerprint, or null when AMC kept none, or its bytes are other ones now. */
function keptBytes(workspace: string, digest: string): Buffer | null {
  if (!/^[a-f0-9]{64}$/.test(digest)) return null;
  const bytes = readContained(workspace, copyName(digest), 4 * 1024 * 1024);
  return sha256Hex(bytes) === digest ? bytes : null;
}
const listFrom = (bytes: Buffer): ToolsConfig => toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8")));
export function keptList(workspace: string, digest: string): ToolsConfig | null {
  try {
    const bytes = keptBytes(workspace, digest);
    return bytes === null ? null : listFrom(bytes);
  } catch { return null; } // no copy of it
}

/** Both names are fingerprints, so an answer stays right. Only a yes is kept, because a copy may still come. */
const fitting = new Set<string>();
/** Whether the signed list of now counts for a chat that is bound to `pinned`. */
export function listFits(workspace: string, pinned: string, { signatureValid, config, digestSha256 }: VerifiedToolsConfigSnapshot): boolean {
  if (!signatureValid || config === null || digestSha256 === null) return false;
  if (digestSha256 === pinned) return true;
  try {
    const bytes = keptBytes(workspace, pinned);
    if (bytes === null) return false;
    if (fitting.has(`${pinned}:${digestSha256}`)) return true;
    if (!onlyQuestionsDiffer(listFrom(bytes), config)) return false;
    fitting.add(`${pinned}:${digestSha256}`);
    return true;
  } catch { return false; } // no copy: the chat stays bound to its own list
}

/** The fingerprint of the list that counts for such a chat now: the one of today when it fits, else its own. */
export function listOfChat(workspace: string, pinned: string): string {
  try {
    const now = loadVerifiedToolsConfigSnapshot(workspace);
    return listFits(workspace, pinned, now) ? now.digestSha256! : pinned;
  } catch { return pinned; }
}
