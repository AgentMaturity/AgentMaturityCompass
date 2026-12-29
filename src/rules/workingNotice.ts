/** What an earlier folder lets an AI do, for the terminal and the page. Only the signed switch decides whether to offer a review. */
import { kindOutcomes, rulesInForce, workingRulesMissing, type KindOutcome, type RulesInForce } from "../governor/yesOutcomes.js";
import { closedNames } from "./closedNames.js";

export const EARLIER_FOLDER = "This folder keeps the rules of an earlier AMC.";
export const REVIEW_IN_CHAT = "/rules update shows the changes.";

interface WorkingNotice {
  readonly earlier?: string;
  /** The switch replaces the earlier file paths. It leaves hand-written lists alone. */
  readonly earlierPaths?: true;
}

export function workingNotice(rules: RulesInForce, kinds?: readonly KindOutcome[]): WorkingNotice {
  const change = workingRulesMissing(rules);
  if (change === null) return {};
  if (rules.firewall === "missing") return { earlier: "The AI cannot use tools here." };
  const rows = kinds ?? kindOutcomes(rules, ["READ_ONLY", "WRITE_LOW"]);
  const read = rows.find(row => row.actionClass === "READ_ONLY"), write = rows.find(row => row.actionClass === "WRITE_LOW");
  const paths = rules.tools?.tools.allowedTools.find(tool => tool.name === "fs.read")?.allow?.paths;
  const narrow = paths?.length === 1 && paths[0] === "./workspace/**";
  const reading = !read?.tools.includes("fs.read") || read.afterYes !== "runs" ? "The AI cannot use the file reader here."
    : narrow ? "The AI can read files only in ./workspace/." : "The signed list limits what the AI can read.";
  const writing = !write?.tools.some(name => ["fs.write", "fs.edit", "apply_patch"].includes(name)) || write.afterYes === "refused" ? "It cannot save files here."
    : write.afterYes === "simulated" ? "AMC only tries out file changes." : "Signed rules limit file changes.";
  return { earlier: `${reading} ${writing}`, ...(narrow && change.tools !== rules.tools && { earlierPaths: true }) };
}

/** A failed read supplies no advice. It cannot prevent a person from seeing a refusal or starting a chat. */
export function earlierRulesHere(workspace: string, agentId?: string): WorkingNotice {
  try { return workingNotice(rulesInForce(workspace, agentId)); } catch { return {}; }
}

/** What to say in place of the usual answer about files, or a warning about names still open under today's rules. */
export function chatRuleNotice(workspace: string, agentId: string, tools: string): { readonly earlier?: string; readonly warning?: string } {
  try {
    const rules = rulesInForce(workspace, agentId), { earlier } = workingNotice(rules);
    if (earlier) return { earlier: tools === "workspace" ? earlier : "The AI cannot use tools in this chat." };
    if (tools === "workspace" && rules.tools && (closedNames(rules.tools)?.open ?? 0) > 0) {
      return { warning: "Some files that usually hold secrets are open. On the page What an AI may do, under Secret files, choose Close them. amc up opens AMC." };
    }
  } catch { /* The chat reports any trouble with the rules when it checks its tools. */ }
  return {};
}
