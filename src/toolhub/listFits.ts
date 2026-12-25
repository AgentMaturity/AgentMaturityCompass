/**
 * Whether a chat that began under one signed list of tools can go on under a newer one. It can when nothing but the rules
 * for commands changed: which exact commands run without a question, more commands that always ask or never run, more names of
 * files that no command can open, and more web sites that commands may reach. Tools, folders, the rest of the fence and
 * everything else have to be the same, or the chat stays bound to its own list. These rules are read from the signed list
 * before each call in any case.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "./toolsSchema.js";
import { loadVerifiedToolsConfigSnapshot, toolsConfigPath, type VerifiedToolsConfigSnapshot } from "./toolhubValidators.js";

/** Where AMC keeps an earlier version of a rules file when it signs a new one. The name is the fingerprint of the bytes. */
export const rulesCopyPath = (workspace: string, digest: string): string => join(workspace, ".amc", "rule-copies", `${digest}.yaml`);

const isBash = ({ name, context }: ToolDefinition): boolean => name === "bash" && context?.kind !== "mcp";
const commandLine = (list: ToolsConfig): ToolDefinition | undefined => list.tools.allowedTools.find(isBash);
/** The list without those rules. An example only tests a rule, and the version says which AMC can read the file. */
const rest = (list: ToolsConfig): string => canonicalize({ ...list, tools: { ...list.tools, version: 0, allowedTools: list.tools.allowedTools.map((tool) => {
  if (!isBash(tool)) return tool;
  const { questions: { skip: _skip, always: _always, ...questions } = {}, ruleExamples: _examples, deny, nativeSandbox, ...others } = tool, { argvRegexDenylist: _never, ...closed } = deny ?? {}, { hiddenNames: _hidden, egress: { allowHosts: _sites, ...egress } = {}, ...fence } = nativeSandbox ?? {};
  return { ...others, questions, ...(nativeSandbox === undefined ? {} : { nativeSandbox: { ...fence, egress } }), ...(Object.keys(closed).length > 0 ? { deny: closed } : {}) };
}) } });
const keeps = (before: readonly string[] = [], after: readonly string[] = []): boolean => before.every((one) => after.includes(one));

/** Whether only those rules differ, and nothing that always asked, never ran or was closed is free now, and no web site was taken away. */
export function onlyQuestionsDiffer(before: ToolsConfig, after: ToolsConfig): boolean {
  const was = commandLine(before), is = commandLine(after);
  return was !== undefined && is !== undefined && rest(before) === rest(after)
    && keeps(was.questions?.always, is.questions?.always) && keeps(was.deny?.argvRegexDenylist, is.deny?.argvRegexDenylist)
    && keeps(was.nativeSandbox?.hiddenNames, is.nativeSandbox?.hiddenNames)
    && keeps(was.nativeSandbox?.egress?.allowHosts, is.nativeSandbox?.egress?.allowHosts);
}

/** Both names are fingerprints, so an answer stays right. Only a yes is kept, because a copy may still come. */
const fitting = new Set<string>();
/** Whether the signed list of now counts for a chat that is bound to `pinned`. */
export function listFits(workspace: string, pinned: string, { signatureValid, config, digestSha256 }: VerifiedToolsConfigSnapshot): boolean {
  if (!signatureValid || config === null || digestSha256 === null) return false;
  if (digestSha256 === pinned || fitting.has(`${pinned}:${digestSha256}`)) return true;
  try {
    const path = rulesCopyPath(workspace, pinned);
    if (!/^[a-f0-9]{64}$/.test(pinned) || statSync(path).size > 4 * 1024 * 1024) return false;
    const bytes = readFileSync(path);
    if (sha256Hex(bytes) !== pinned || !onlyQuestionsDiffer(toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8"))), config)) return false;
    fitting.add(`${pinned}:${digestSha256}`);
    return true;
  } catch { return false; } // no copy: the chat stays bound to its own list
}

/** The fingerprint of the list that counts for such a chat now: the one of today when it fits, else its own. */
export function listOfChat(workspace: string, pinned: string): string {
  try {
    if (sha256Hex(readFileSync(toolsConfigPath(workspace))) === pinned) return pinned;
    const now = loadVerifiedToolsConfigSnapshot(workspace);
    return listFits(workspace, pinned, now) ? now.digestSha256! : pinned;
  } catch { return pinned; }
}
