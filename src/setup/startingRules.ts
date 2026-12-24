/**
 * The rules a workspace starts with, in one place: which files stay closed, which file tools are offered, and for which
 * kinds of action a person's yes makes a call run. `amc init --coding` and `--regulated` build on the same rows, so a
 * normal workspace and a coding one never drift apart.
 */
import YAML from "yaml";
import { approvalRuleForAction } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import type { ActionPolicy } from "../governor/actionPolicySchema.js";
import { writeRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { defaultToolsConfig, toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** Files that usually hold secrets: the file tools a set-up offers never read or write them. */
const SECRET_PATHS: readonly string[] = ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/id_rsa*", "**/id_ed25519*",
  "**/.ssh/**", "**/.aws/**", "**/.gnupg/**", "**/.netrc", "**/.npmrc", "**/.pypirc", "**/secrets/**"];

/** The kinds for which a yes can make the call run: a change to a file, and an action such as sending or deleting. */
export type WorkingKind = Extract<ActionClass, "WRITE_LOW" | "WRITE_HIGH">;
const WORKING_KINDS: readonly WorkingKind[] = ["WRITE_LOW", "WRITE_HIGH"];

const defaultTool = (name: string): ToolDefinition => defaultToolsConfig().tools.allowedTools.find((tool) => tool.name === name)!;

/** fs.read, fs.write and fs.edit over the workspace folder, without the files that usually hold secrets. */
export function fileToolRows(): ToolDefinition[] {
  return ["fs.read", "fs.write", "fs.edit"].map((name) => {
    const tool = defaultTool(name);
    return { ...tool, allow: { ...tool.allow, paths: ["./**"] }, deny: { ...tool.deny, paths: [...(tool.deny?.paths ?? []), ...SECRET_PATHS] } };
  });
}

/** The to-do list of the AI, its plan, the hand-over of a plan, and its questions. They write into the signed record of their own chat and change no file. */
export const RECORD_TOOL_NAMES: readonly string[] = ["todo", "plan", "plan_exit", "ask_user"];
export const recordToolRows = (): ToolDefinition[] => RECORD_TOOL_NAMES.map((name) => ({ name, actionClass: "READ_ONLY" }));

/**
 * The same policy, except that a call of these kinds runs for real once people approved exactly that call
 * (`executeOnApproval`); without their yes it stays SIMULATE. For WRITE_HIGH the approval stands in for the owner's
 * execution ticket. A rule that may not execute, or that is sensitive, cannot run on a yes and stays as it is.
 */
export function withWorkingYes(policy: ActionPolicy, kinds: readonly WorkingKind[] = WORKING_KINDS): ActionPolicy {
  return { ...policy, actions: policy.actions.map((rule) =>
    !kinds.some((kind) => kind === rule.actionClass) || !rule.allowExecute || rule.sensitive ? rule
      : rule.actionClass === "WRITE_HIGH" ? { ...rule, executeOnApproval: true, requireExecTicket: false } : { ...rule, executeOnApproval: true }) };
}

/**
 * The tool list of a new workspace: its files, the two tools that only list names, and the four that write only into the
 * record of a chat (`recordToolRows`). No shell and nothing that uses
 * the network. No `grep` either: it reads the content of every file it finds, and a path rule cannot hold it back.
 */
export function startingToolsConfig(): ToolsConfig {
  const { tools } = defaultToolsConfig();
  return toolsConfigSchema.parse({ tools: { ...tools, allowedTools: [...fileToolRows(), defaultTool("ls"), defaultTool("glob"), ...recordToolRows()] } });
}

/** The default tool lists of earlier versions, by the sha256 of the file AMC wrote. */
const EARLIER_DEFAULT_LISTS: ReadonlySet<string> = new Set([
  "13314a2a6b8942d15f0124867dd7edb9537d74be3f22e7efdc3393113dcd74f3", // from 17 February 2026
  "fe830cd7ba8a30367d6e332300051ddf36820db0bef86ce34517f759ec26a9f7", // from 25 August 2026
  "5c905e75193056ed990b41424c28c79ae10920f70682141e58d9dad1b7d83549", // from 25 August 2026, until 8 November 2026
  "5a161408f4bedc309e897277cf5862afdb51e0caa013135da3b7da05f334c95f"  // the first list without a shell, from 23 December 2026
]);
/** Whether a tool list is an earlier default that nobody touched, so no person ever chose it. */
export const isDefaultToolList = (digest: string): boolean => EARLIER_DEFAULT_LISTS.has(digest) || digest === sha256Hex(YAML.stringify(defaultToolsConfig()));

/**
 * What an owner signs to give an existing workspace the working rules, or null when it has them. The values a person made
 * stricter stay. A tool list that somebody wrote stays too; only an untouched default gives way to the newer list. Where
 * the approval rules ask fewer than two different people for WRITE_HIGH, that kind stays as it is. `kinds` are the kinds
 * whose rule changes.
 */
export function missingWorkingRules(now: { readonly policy: ActionPolicy; readonly tools: ToolsConfig; readonly toolsDigest: string | null; readonly approvals: ApprovalPolicy;
  readonly firewall: boolean }): { readonly policy: ActionPolicy; readonly tools: ToolsConfig; readonly firewall: boolean; readonly kinds: readonly ActionClass[] } | null {
  const sending = approvalRuleForAction(now.approvals, "WRITE_HIGH");
  const policy = withWorkingYes(now.policy, sending.requiredApprovals >= 2 && sending.requireDistinctUsers ? WORKING_KINDS : ["WRITE_LOW"]);
  const tools = now.toolsDigest !== null && isDefaultToolList(now.toolsDigest) ? startingToolsConfig() : now.tools;
  const kinds = policy.actions.filter((rule, index) => canonicalize(rule) !== canonicalize(now.policy.actions[index])).map((rule) => rule.actionClass);
  return kinds.length === 0 && tools === now.tools && now.firewall ? null : { policy, tools, firewall: !now.firewall, kinds };
}

/**
 * The signed firewall policy without which every tool call is refused. `warn` writes down what it finds and blocks
 * nothing. AMC keeps a mark of it outside the workspace; where that place cannot be used (the home folder itself as the
 * workspace, or a home that cannot be written) the workspace is made all the same, its tools stay off, and this says why.
 */
export function switchToolsOn(workspace: string): void {
  try {
    writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
  } catch (error) {
    process.stderr.write(`Tools stay off in this workspace: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
