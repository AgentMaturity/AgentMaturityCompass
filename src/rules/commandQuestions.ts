/**
 * "Runs without a question" and "Always asks": what the signed line for commands says about one command. The order is
 * never, always asks, without a question, asks. A rule that takes the question away names one whole command, or all that
 * only look at this folder. It counts only in a chat of AMC, only inside the fence, and only while one yes would be enough.
 * The gate of the chat, the pipeline and the check just before the start each ask here anew. Nobody hands the answer on.
 */
import { basename, posix, resolve } from "node:path";
import { existsSync, statSync } from "node:fs";
import { defaultApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { commandRulesCoverCommand, commandRuleWords, denyPatternHits, readChatCommand, readShellCommand, scriptWords, type JudgedCommand } from "../enforce/shellCommandJudge.js";
import { actionPolicyPath, loadActionPolicy } from "../governor/actionPolicyStore.js";
import { managedApprovalRequirement } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { commandVerdict, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { insideWorkspace } from "../tools/builtin/workspacePath.js";
import { approvalRuleForCall, commandsFenced } from "./callRule.js";
import { commandsKeepNames, isName, LOOKS, openForCommands } from "./keptNames.js";
import { looksOf, readsOnly, wholeLine } from "./onlyLooks.js";
import { proposedDenyPattern } from "./ruleProposal.js";

const COMMAND = { toolName: "bash", actionClass: "WRITE_HIGH" } as const;

/** Programs that delete, send, or act on something outside this folder, whatever words follow them. */
const ALWAYS = new Set(["rm", "rmdir", "rimraf", "unlink", "shred", "dd", "truncate", "trash", "mv", "curl", "wget", "http", "https", "nc", "ncat", "netcat", "socat", "telnet", "scp", "sftp", "ftp", "rsync", "ssh", "mail",
  "gh", "glab", "kubectl", "helm", "terraform", "aws", "gcloud", "az", "fly", "vercel", "netlify", "heroku", "sudo", "doas"]);
/** Words that make a program of the second kind delete or send, wherever they stand. Too many is only one more question. */
const WITH_WORD: Readonly<Record<string, ReadonlySet<string>>> = {
  git: new Set(["push", "clean", "reset", "restore", "checkout", "switch", "stash", "rm", "mv", "rebase", "filter-branch", "gc", "send-email", "send-pack", "http-push", "update-ref", "expire", "prune-packed", "deinit"]),
  find: new Set(["-delete"])
};
const PUBLISHES = new Set(["publish", "unpublish", "deprecate", "deploy", "release", "push", "upload", "clean", "prune", "rmi", "rm",
  "delete", "del", "destroy", "remove", "drop", "purge", "wipe", "reset", "erase"]);
/** Whether a command deletes, moves away or sends. No rule and no yes for a whole chat takes the question away then. */
export function deletesOrSends(words: readonly string[]): boolean {
  if (readsOnly(words)) return false; // `cat docs/release.md` reads a file, whatever its name says
  const [program = "", ...rest] = words.slice(words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))), name = basename(program).toLowerCase();
  // `npm run release:all` names what it does in the same way as `npm publish`. Git also gets names of files and branches, such as docs/release.md, so only whole words count there.
  const parts = (word: string): readonly string[] => name === "git" ? [word.toLowerCase().replace(/^--/, "")] : word.toLowerCase().split(/[^a-z]+/);
  return ALWAYS.has(name) || rest.some((word) => WITH_WORD[name]?.has(word) || (name === "git" && /^-[a-z]*d[a-z]*$/i.test(word)) || parts(word).some((part) => PUBLISHES.has(part)));
}

/** A word that names a place outside this folder, also behind an option, "=", "," or ":". On a Mac the fence leaves reading open there. */
const outside = (word: string): boolean => /(?:^(?:-[a-z]+)?|[=,]|:(?!\/\/))(?:\/|~|\.\.(?:\/|$))|\/\.\.(?:\/|$)|file:\/\//i.test(word);
const needsAsking = (command: JudgedCommand): boolean => deletesOrSends(command.words) || command.words.some(outside);

/** The one reason of askRefusal that the signature of a rule takes away itself, see closingFirst. */
export const CLOSE_NAMES_FIRST = "First close the secret files for commands, under Read files.";
/** Why no command may run without a question here now, or null. `ownYes`: the owner signs in the same step that one yes is enough. */
export function askRefusal(workspace: string, list: ToolsConfig, ownYes = false): string | null {
  if (managedApprovalRequirement(loadManagedState(), COMMAND.toolName, null, COMMAND.actionClass) !== null) return "Your organisation wants a yes for each command, so this rule would change nothing.";
  const { verdict, policy: signed } = loadVerifiedApprovalPolicy(workspace), policy = verdict === "missing" ? defaultApprovalPolicy() : signed; // a new folder has only the usual rules
  if (policy === null) return "AMC could not check the rules about who has to say yes. Look at them in House rules first.";
  const { requiredApprovals, requireDistinctUsers } = approvalRuleForCall(policy, COMMAND);
  if (!ownYes && (requiredApprovals > 1 || requireDistinctUsers)) return "Two people have to say yes to a command here, so a rule cannot take the question away.";
  try {
    if (existsSync(actionPolicyPath(workspace)) && loadActionPolicy(workspace).actions.some((rule) => rule.actionClass === COMMAND.actionClass && rule.sensitive)) return "The house rules want a person for each command, so this rule would change nothing.";
  } catch { return "AMC could not check the house rules, so it asks before each command."; }
  if (!commandsFenced(workspace, list)) return "AMC takes the question away only for a command inside its fence, and there is none here.";
  if (commandsKeepNames(list)) return null;
  if (openForCommands(list)?.some(isName) === false) return "Somebody closed files by hand, and commands can still read them, so AMC asks before each command. Under Read files, Pro shows them.";
  return CLOSE_NAMES_FIRST;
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
  return one.words.some(outside) ? OUTSIDE : null;
}
const OUTSIDE = "This command names a place outside this folder, so AMC asks each time.";

/**
 * Why a line keeps its question under a yes for all commands of a chat, or null. It loses the question when AMC reads the
 * whole line and that yes would let each of its commands run alone. A signed rule names one whole command, see keepsQuestion.
 */
export function chatKeepsQuestion(workspace: string, { command, workdir }: { readonly command: string; readonly workdir: string }): string | null {
  const reading = readChatCommand(command), commands = wholeLine(reading), several = reading.plan.segments.length > 1;
  if (commands.length === 0) return several ? "AMC cannot judge each command of this line alone, so it asks each time." : "This command starts another one, so AMC asks each time.";
  if (commands.some(({ words }) => deletesOrSends(words))) return "Deleting and sending always ask.";
  const placeOf = (folder: string, path: string): string | null => { try { return insideWorkspace(workspace, resolve(folder, path)).full; } catch { return null; } };
  let folder = placeOf(workspace, workdir), moved = false;
  for (const { words } of commands) {
    if (folder === null) return OUTSIDE;
    const [program = "", to, ...more] = words, script = scriptWords(words);
    if (several && MOVES.has(program)) {
      // After one step into a folder of this one, each word still means a file in it. AMC follows no second step.
      if (moved || program !== "cd" || to === undefined || to.startsWith("-") || more.length > 0) return "AMC cannot tell in which folder the commands of this line run, so it asks each time.";
      [folder, moved] = [placeOf(folder, to), true];
      if (folder === null) return OUTSIDE;
    } else if (words.some(outside)) return OUTSIDE;
    if (script !== null && scriptAsks(workspace, folder, script)) return "AMC cannot tell which file this command starts, or a rule names it, so AMC asks each time.";
  }
  return null;
}
const MOVES = new Set(["cd", "chdir", "pushd", "popd"]);

/** Whether `sh check.sh` keeps its question: the file has to be in this folder, because a shell looks for a missing one elsewhere, and a rule about `./check.sh` counts here too. */
function scriptAsks(workspace: string, folder: string, [path = "", ...words]: readonly string[]): boolean {
  try {
    if (!statSync(insideWorkspace(workspace, resolve(folder, path)).full).isFile()) return true;
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), name = posix.normalize(path);
    return !signatureValid || config === null || [name, `./${name}`].some((form) => ["always", "never"].includes(questionFor(workspace, config, { command: [form, ...words].join(" ") }).is));
  } catch { return true; }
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
  const commands = workdir === undefined || workdir === "." ? wholeLine(reading) : [], looks = tool.questions?.looking === true ? looksOf(workspace, list, commands) : [];
  const free = commands.map((one, at) => looks[at] === true ? LOOKS : needsAsking(one) ? undefined : skipOf(tool, one));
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
