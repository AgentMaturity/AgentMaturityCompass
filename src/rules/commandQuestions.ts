/**
 * "Runs without a question" and "Always asks": what the signed line for commands says about one command. The order is
 * never, always asks, without a question, asks. A rule that takes the question away names one whole command, and it counts
 * only in a chat of AMC, only inside the fence, and only while one yes would be enough. The gate of the chat, the pipeline
 * and the check just before the start each ask here anew. Nobody hands the answer on.
 */
import { basename } from "node:path";
import { existsSync } from "node:fs";
import { loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { commandRulesCoverCommand, commandRuleWords, denyPatternHits, readShellCommand, type JudgedCommand } from "../enforce/shellCommandJudge.js";
import { actionPolicyPath, loadActionPolicy } from "../governor/actionPolicyStore.js";
import { managedApprovalRequirement } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { FENCE_CLOSES_GIT, FENCE_HIDES_NAMES } from "../sandbox/fenceFields.js";
import { commandVerdict, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { approvalRuleForCall, commandsFenced } from "./callRule.js";
import { commandsKeepNames, isName, openForCommands } from "./keptNames.js";
import { proposedDenyPattern } from "./ruleProposal.js";

const COMMAND = { toolName: "bash", actionClass: "WRITE_HIGH" } as const;

/** Programs that delete, send, or act on something outside this folder, whatever words follow them. */
const ALWAYS = new Set(["rm", "rmdir", "rimraf", "unlink", "shred", "dd", "truncate", "trash", "mv", "curl", "wget", "http", "https", "nc", "ncat", "netcat", "socat", "telnet", "scp", "sftp", "ftp", "rsync", "ssh", "mail",
  "gh", "glab", "kubectl", "helm", "terraform", "aws", "gcloud", "az", "fly", "vercel", "netlify", "heroku", "sudo", "doas"]);
/** Words that make a program of the second kind delete or send, wherever they stand. Too many is only one more question. */
const WITH_WORD: Readonly<Record<string, ReadonlySet<string>>> = {
  git: new Set(["push", "clean", "reset", "restore", "checkout", "switch", "stash", "rm", "mv", "rebase", "filter-branch", "gc", "send-email", "-D", "--delete", "-d"]),
  find: new Set(["-delete"])
};
const PUBLISHES = new Set(["publish", "unpublish", "deprecate", "deploy", "release", "push", "upload", "clean", "prune", "rmi", "rm",
  "delete", "del", "destroy", "remove", "drop", "purge", "wipe", "reset", "erase"]);
/** Whether a command deletes, moves away or sends. No rule and no yes for a whole chat takes the question away then. */
export function deletesOrSends(words: readonly string[]): boolean {
  const [program = "", ...rest] = words.slice(words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))), name = basename(program).toLowerCase();
  // `npm run release:all` names what it does in the same way as `npm publish`.
  return ALWAYS.has(name) || rest.some((word) => WITH_WORD[name]?.has(word) || (name !== "git" && word.toLowerCase().split(/[^a-z]+/).some((part) => PUBLISHES.has(part))));
}

/** A word that names a place outside this folder. On a Mac the fence leaves reading open there. */
const outside = (word: string): boolean => /(?:^|=)(?:\/|~|\.\.(?:\/|$))|\/\.\.(?:\/|$)/.test(word);
/** `.git/config` can name programs that Git starts, and a command with a yes could write that. */
const openGit = ({ words }: JudgedCommand): boolean => !FENCE_CLOSES_GIT && words.some((word) => basename(word) === "git");
const needsAsking = (command: JudgedCommand): boolean => deletesOrSends(command.words) || command.words.some(outside) || openGit(command);

/** Why no command may run without a question here now, or null. */
export function askRefusal(workspace: string, list: ToolsConfig): string | null {
  if (managedApprovalRequirement(loadManagedState(), COMMAND.toolName, null, COMMAND.actionClass) !== null) return "Your organisation wants a yes for each command, so this rule would change nothing.";
  const { policy } = loadVerifiedApprovalPolicy(workspace);
  if (policy === null) return "AMC could not check the rules about who has to say yes. Look at them in House rules first.";
  const { requiredApprovals, requireDistinctUsers } = approvalRuleForCall(policy, COMMAND);
  if (requiredApprovals > 1 || requireDistinctUsers) return "Two people have to say yes to a command here, so a rule cannot take the question away.";
  try {
    if (existsSync(actionPolicyPath(workspace)) && loadActionPolicy(workspace).actions.some((rule) => rule.actionClass === COMMAND.actionClass && rule.sensitive)) return "The house rules want a person for each command, so this rule would change nothing.";
  } catch { return "AMC could not check the house rules, so it asks before each command."; }
  if (!commandsFenced(workspace, list)) return "AMC takes the question away only for a command inside its fence, and there is none here.";
  if (commandsKeepNames(list)) return null;
  if (openForCommands(list)?.some(isName) === false) return "Somebody closed files by hand, and commands can still read them, so AMC asks before each command. Under Read files, Pro shows them.";
  return FENCE_HIDES_NAMES ? "First close the secret files for commands, under Read files." : "The fence of this AMC cannot close secret files for commands yet, so AMC asks before each command.";
}

/** Whether the rules want nobody's yes for a command, so that "Always asks" has nobody to ask. */
export const nobodyAsked = (workspace: string): boolean => {
  const { policy } = loadVerifiedApprovalPolicy(workspace);
  return policy !== null && managedApprovalRequirement(loadManagedState(), COMMAND.toolName, null, COMMAND.actionClass) === null && approvalRuleForCall(policy, COMMAND).requiredApprovals === 0;
};

/** Why this one command keeps its question, or null. The words are plain, without a key in them. */
export function keepsQuestion(command: string): string | null {
  const reading = readShellCommand(command), [one, ...inner] = reading.commands, words = commandRuleWords(command) ?? [];
  if (reading.unread !== null || one === undefined) {
    const example = /^(?:npm|pnpm|yarn)$/.test(command) ? `${command} test` : "node build.js";
    return words.length === 1 ? `${command} can run anything, so this would be a yes to everything. Name the whole command, for example ${example}.`
      : "AMC cannot see what this command starts, so it asks each time. Name a command such as npm test.";
  }
  if (deletesOrSends(one.words) || inner.some(({ words: more }) => deletesOrSends(more))) return "Deleting and sending always ask.";
  if (inner.length > 0) return "This command starts another one. Name that one by itself, for example npm test.";
  if (one.words.some(outside)) return "This command names a place outside this folder, so AMC asks each time.";
  return openGit(one) ? "Git can start other programs from its settings, and a command can change those here. So AMC asks before each git command." : null;
}

/** "never": it does not run. "always": it asks, also when somebody said yes for the whole chat. "free": it runs without a question. */
export interface CommandAnswer { readonly is: "never" | "always" | "free" | "asks"; readonly rule: string | null }

/** What the signed line says about one call. A command that AMC cannot read whole asks. */
export function questionFor(workspace: string, list: ToolsConfig, args: Readonly<Record<string, unknown>>): CommandAnswer {
  const tool = list.tools.allowedTools.find(({ name, context }) => name === "bash" && context?.kind !== "mcp"), { command, workdir } = args;
  if (tool === undefined || typeof command !== "string") return { is: "asks", rule: null };
  const verdict = commandVerdict(tool, args);
  if (!verdict.ok) return { is: "never", rule: verdict.pattern ?? null };
  const reading = readShellCommand(command);
  const always = tool.questions?.always?.find((words) => { const pattern = proposedDenyPattern(words); return pattern === null || denyPatternHits(new RegExp(pattern, "i"), command, reading); });
  if (always !== undefined) return { is: "always", rule: always };
  // A command that another one starts (`env ls`) makes the reading longer than the line. Then the words do not say all, and it asks.
  const whole = (workdir === undefined || workdir === ".") && reading.unread === null && reading.commands.length === reading.plan.segments.length;
  const free = whole ? reading.commands.map((one) => needsAsking(one) ? undefined : skipOf(tool, one)) : [];
  return free.length > 0 && !free.includes(undefined) && askRefusal(workspace, list) === null ? { is: "free", rule: [...new Set(free)].join(", ") } : { is: "asks", rule: null };
}
const skipOf = (tool: ToolDefinition, command: JudgedCommand): string | undefined =>
  tool.questions?.skip?.find((entry) => commandRulesCoverCommand([{ words: commandRuleWords(entry) ?? [], exact: true }], command));

/** Whether a rule asks a person each time before this command, or AMC cannot read the rules. A yes for a whole chat does not cover it then. */
export function alwaysAsks(workspace: string, step: { readonly command: string; readonly workdir: string }): boolean {
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return !signatureValid || config === null || questionFor(workspace, config, { ...step }).is === "always";
  } catch { return true; }
}

/** The words of the rule that lets this call of a chat run without a question, read from the signed list now, or null. */
export function signedRuleFor(workspace: string, call: { readonly name: string; readonly arguments: Readonly<Record<string, unknown>> }): string | null {
  if (call.name !== "bash") return null;
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), answer = signatureValid && config !== null ? questionFor(workspace, config, call.arguments) : null;
    return answer?.is === "free" ? answer.rule : null;
  } catch { return null; } // AMC could not read a rule, so it asks
}
