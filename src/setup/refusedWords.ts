import { patternWords } from "../console/assets/aiRules/patternWords.js";
import { earlierRulesHere, REVIEW_IN_CHAT } from "../rules/workingNotice.js";

const RULES = "/rules shows the rules.", HOOKS = "/hooks shows them.";
const USED_UP: Readonly<Record<string, string>> = { WRITE_LOW: "small changes", WRITE_HIGH: "commands" };

/**
 * Why AMC did not let a step run, for a person at a terminal, with the command that shows more. Null: the reason itself says it
 * best. `text`: what the engine wrote for the AI and for the record, which stays as it is; /show opens it.
 * The page has the same in src/console/assets/chat/workFacts.js.
 */
export function refusedWords(text: string, workspace?: string): string | null {
  const reason = /^\[amc\] guard denied: ([\s\S]+)$/.exec(text)?.[1];
  if (reason === undefined) return null;
  const rule = /^[^\n]*?blocked by deny pattern: ([^\n]+?)(?:; the agent's command, cleaned: |\n|$)/.exec(reason)?.[1];
  if (rule !== undefined) {
    const never = patternWords(rule); // one that somebody wrote by hand has no words
    return never === rule ? `A rule of this folder does not allow it. ${RULES}` : `A rule of this folder says never: ${never}. ${RULES}`;
  }
  if (/^[^\n]*?a command in this line is not one of the allowed commands/.test(reason)) return `Only some commands may run in this folder, and this one is not on the list. ${RULES}`;
  if (/^[^\n]*?path '[^\n]*' blocked by denylist/.test(reason)) return `This file is closed. An AI cannot open it with any tool for files. ${RULES}`;
  if (/^[^\n]*?path '[^\n]*' not in allowlist/.test(reason)) {
    return `This place is not open to an AI here. ${workspace && earlierRulesHere(workspace).earlierPaths ? REVIEW_IN_CHAT : RULES}`;
  }
  if (/^[^\n]*?path is outside the workspace: /.test(reason)) return "This place is outside this folder. /add-dir lets the AI read one more folder.";
  const unread = /requires reading "([^"\n]+)" first/.exec(reason)?.[1];
  if (unread !== undefined) return `The AI had not read ${unread.split(/[\\/]/).at(-1)} in this chat. AMC lets it change a file only after it has read it.`;
  const spent = /^daily tool budget exhausted for ([A-Z_]+)/.exec(reason)?.[1];
  if (spent !== undefined) return `This agent has used up its number of ${USED_UP[spent] ?? "steps of this kind"} for today. amc budgets status shows the numbers. An owner can change them.`;
  // With "#3" one hook stopped the step, and its own words follow. Without it AMC did not run the hooks at all.
  const [, one, said] = /^\[amc: hook refusal [^\n]*\n(?:hooks\.json sha256 \S+|managed-floor: [^\n]*?)( \w+ #\d+)?: ([\s\S]*?)\n\[amc: end of hook refusal /.exec(reason) ?? [];
  if (said === undefined) return null;
  if (one !== undefined) return `A hook stopped it: "${said.replace(/\s+/g, " ").trim()}" /hooks shows the hooks.`;
  return `AMC cannot use ${/^(?:a file of |AMC cannot use )?your hooks for all folders\b/.test(said) ? "your hooks for all folders as they are now, so it stops this step" : "the hooks of this folder as they are now, so it stops every step"}. ${HOOKS}`;
}
