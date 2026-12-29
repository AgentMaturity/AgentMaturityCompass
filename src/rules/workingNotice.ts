/** What an earlier folder lets an AI do, for the terminal and the page. Only the signed switch decides whether to offer a review. */
import { defaultActionPolicy } from "../governor/actionPolicyStore.js";
import { kindOutcomes, rulesInForce, workingRulesMissing, type KindOutcome, type RulesInForce } from "../governor/yesOutcomes.js";
import { withWorkingYes } from "../setup/startingRules.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { canonicalize } from "../utils/json.js";
import { closedNames } from "./closedNames.js";

export const EARLIER_FOLDER = "This folder keeps the rules of an earlier AMC.";
export const REVIEW_IN_CHAT = "/rules update shows the changes.";
const NO_TOOLS = "The AI cannot use tools here.";

interface WorkingNotice {
  readonly earlier?: string;
  /** The switch replaces the earlier file paths. It leaves hand-written lists alone. */
  readonly earlierPaths?: true;
  /** The same words where the rules are strict on purpose, so that nothing offers a review. */
  readonly stricter?: string;
}

/** What the signed rules let an AI do with files, or null where the switch has nothing to add. `earlier`: an earlier AMC wrote both the list and the policy, and nobody
 *  changed them. A list or a policy that somebody wrote, and a folder for regulated work, are strict on purpose: AMC says what counts and pushes nobody. */
function filesNow(rules: RulesInForce, kinds?: readonly KindOutcome[]): { readonly words: string; readonly narrow: boolean; readonly earlier: boolean } | null {
  const change = workingRulesMissing(rules);
  if (change === null) return null;
  const policy = canonicalize(rules.governor().policy), known = defaultActionPolicy();
  const earlier = change.tools !== rules.tools && [known, withWorkingYes(known)].some(one => canonicalize(one) === policy) && ordinaryWorkspace(rules.workspace);
  if (rules.firewall === "missing") return { words: NO_TOOLS, narrow: false, earlier };
  const rows = kinds ?? kindOutcomes(rules, ["READ_ONLY", "WRITE_LOW"]);
  const read = rows.find(row => row.actionClass === "READ_ONLY"), write = rows.find(row => row.actionClass === "WRITE_LOW");
  const paths = rules.tools?.tools.allowedTools.find(tool => tool.name === "fs.read")?.allow?.paths;
  const narrow = paths?.length === 1 && paths[0] === "./workspace/**";
  const reading = !read?.tools.includes("fs.read") || read.afterYes !== "runs" ? "The AI cannot use the file reader here."
    : narrow ? "The AI can read files only in ./workspace/." : "The signed list limits what the AI can read.";
  const writing = !write?.tools.some(name => ["fs.write", "fs.edit", "apply_patch"].includes(name)) || write.afterYes === "refused" ? "It cannot save files here."
    : write.afterYes === "simulated" ? "AMC only tries out file changes." : "Signed rules limit file changes.";
  return { words: `${reading} ${writing}`, narrow, earlier };
}

export function workingNotice(rules: RulesInForce, kinds?: readonly KindOutcome[]): WorkingNotice {
  const now = filesNow(rules, kinds);
  if (now === null) return {};
  return now.earlier ? { earlier: now.words, ...(now.narrow && { earlierPaths: true }) } : { stricter: now.words };
}

/** Without a signed firewall policy no tool works, and nobody chose that. So an ordinary folder names the way out, also beside a list that somebody changed. */
export function toolsOff(rules: RulesInForce, command: string): string | null {
  return rules.firewall === "missing" && workingRulesMissing(rules) !== null && ordinaryWorkspace(rules.workspace) ? `${NO_TOOLS} ${command} shows what would change.` : null;
}

/** A failed read supplies no advice. It cannot prevent a person from seeing a refusal or starting a chat. */
export function earlierRulesHere(workspace: string, agentId?: string): WorkingNotice {
  try { return workingNotice(rulesInForce(workspace, agentId)); } catch { return {}; }
}

/** `earlier`: what to say in place of the usual answer about files. `review`: the line above it in a folder from an earlier AMC. `warning`: names still open under the list of this folder, which no review closes. */
export function chatRuleNotice(workspace: string, agentId: string, tools: string): { readonly review?: string; readonly earlier?: string; readonly warning?: string } {
  try {
    const rules = rulesInForce(workspace, agentId), now = filesNow(rules), off = toolsOff(rules, "/rules update");
    if (now?.earlier) return { review: `${EARLIER_FOLDER} ${REVIEW_IN_CHAT}`, earlier: tools === "workspace" ? now.words : "The AI cannot use tools in this chat." };
    if (off !== null) return { earlier: off };
    if (tools !== "workspace") return {};
    const open = rules.tools !== null && (closedNames(rules.tools)?.open ?? 0) > 0;
    return { ...(now && { earlier: now.words }),
      ...(open && { warning: "Some files that usually hold secrets are open. On the page What an AI may do, under Secret files, choose Close them. amc up opens AMC." }) };
  } catch { /* The chat reports any trouble with the rules when it checks its tools. */ }
  return {};
}
