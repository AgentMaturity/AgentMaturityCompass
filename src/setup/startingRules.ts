/**
 * The rules a workspace starts with, in one place: which files stay closed, which file tools are offered, and for which
 * kinds of action a person's yes makes a call run. `amc init --coding` and `--regulated` build on the same rows, so a
 * normal workspace and a coding one never drift apart.
 */
import YAML from "yaml";
import { approvalRuleForAction } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import type { ActionPolicy } from "../governor/actionPolicySchema.js";
import { LOOKING } from "../rules/keptNames.js";
import { writeRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { SECRET_PATHS } from "../toolhub/closedPaths.js";
import { defaultToolsConfig, toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** The kinds for which a yes can make the call run: a change to a file, an action such as sending or deleting, and a web page. */
export type WorkingKind = Extract<ActionClass, "WRITE_LOW" | "WRITE_HIGH" | "NETWORK_EXTERNAL">;
/** What every new folder starts with. An owner switches the network on by itself, in House rules. */
const WORKING_KINDS: readonly WorkingKind[] = ["WRITE_LOW", "WRITE_HIGH"];

const defaultTool = (name: string): ToolDefinition => defaultToolsConfig().tools.allowedTools.find((tool) => tool.name === name)!;

/** The names of secret files that AMC closed until 25 December 2026. Only for knowing a list from before. */
const CLOSED_BEFORE: readonly string[] = ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/id_rsa*", "**/id_ed25519*",
  "**/.ssh/**", "**/.aws/**", "**/.gnupg/**", "**/.netrc", "**/.npmrc", "**/.pypirc", "**/secrets/**"];

/** fs.read, fs.write and fs.edit over the workspace folder, without the files that usually hold secrets. */
export function fileToolRows(closed: readonly string[] = SECRET_PATHS): ToolDefinition[] {
  return ["fs.read", "fs.write", "fs.edit"].map((name) => {
    const tool = defaultTool(name);
    return { ...tool, allow: { ...tool.allow, paths: ["./**"] }, deny: { ...tool.deny, paths: [...(tool.deny?.paths ?? []), ...closed] } };
  });
}

/** The to-do list of the AI, its plan, the hand-over of a plan, and its questions. They write into the signed record of their own chat and change no file. */
export const RECORD_TOOL_NAMES: readonly string[] = ["todo", "plan", "plan_exit", "ask_user"];
const recordToolRows = (): ToolDefinition[] => RECORD_TOOL_NAMES.map((name) => ({ name, actionClass: "READ_ONLY" }));
/** Listing names, and searching the text of files. The search keeps to the files that fs.read may read (src/tools/builtin/searchTools.ts). */
function searchRows(): ToolDefinition[] {
  const { allow, deny } = fileToolRows()[0]!;
  return [defaultTool("ls"), defaultTool("glob"), { ...defaultTool("grep"), allow: { paths: allow!.paths }, deny: { paths: deny!.paths } }];
}

/**
 * The same policy, except that a call of these kinds runs for real once people approved exactly that call
 * (`executeOnApproval`); without their yes it stays SIMULATE. For WRITE_HIGH the approval stands in for the owner's
 * execution ticket. A rule that may not execute, or that is sensitive, cannot run on a yes and stays as it is. The network
 * is the exception: its rule starts closed, so naming that kind opens it, for calls with a yes only.
 */
export function withWorkingYes(policy: ActionPolicy, kinds: readonly WorkingKind[] = WORKING_KINDS): ActionPolicy {
  return { ...policy, actions: policy.actions.map((rule) =>
    !kinds.some((kind) => kind === rule.actionClass) || rule.sensitive || (!rule.allowExecute && rule.actionClass !== "NETWORK_EXTERNAL") ? rule
      : rule.actionClass === "NETWORK_EXTERNAL" ? { ...rule, allowExecute: true, executeOnApproval: true, requireExecTicket: false }
      : rule.actionClass === "WRITE_HIGH" ? { ...rule, executeOnApproval: true, requireExecTicket: false } : { ...rule, executeOnApproval: true }) };
}

/** What the eight products and A4 say about the agent of a chat, in numbers (src/surfaces/lookTool.ts). */
const LOOK: ToolDefinition = { name: "amc_look", actionClass: "READ_ONLY" };
/** Hands an AI only skills that a person accepted, so that it can start a fitting one by itself. */
const SKILLS: ToolDefinition = { name: "skill.load", actionClass: "READ_ONLY" };
/** Gives an AI helpers, only in a chat where a person switched them on. */
const HELPERS: ToolDefinition = { name: "delegate", actionClass: "READ_ONLY" };

/** What looks like a key of a known service stays out of the files that an AI writes: AMC refuses such a call. A list with this rule says version 3. */
const NO_KEYS_IN_FILES = { version: 3, contentGuard: { secrets: "refuse" } } as const;

/** Start a command that runs on, look at it and stop it. The command itself is asked about, and fenced, as bash. */
export const BACKGROUND_TOOLS: readonly ToolDefinition[] = [{ name: "job_start", actionClass: "WRITE_HIGH" }, ...["job_list", "job_output", "job_kill"].map((name) => ({ name, actionClass: "READ_ONLY" as const }))];

/**
 * The tool list of a new workspace: its files, the tools that list names and search text, the four that write only into the
 * record of a chat (`recordToolRows`), `amc_look`, the skills and the helpers. No shell and nothing that uses the network.
 */
export function startingToolsConfig(): ToolsConfig {
  const { tools } = defaultToolsConfig();
  return toolsConfigSchema.parse({ tools: { ...tools, ...NO_KEYS_IN_FILES, allowedTools: [...fileToolRows(), ...searchRows(), ...recordToolRows(), LOOK, SKILLS, HELPERS] } });
}

/** The line for commands: in the fence of this computer, changing files only in this folder, without the internet and, on a Mac, without the rest of the home folder. */
export function fencedCommandTool(): ToolDefinition {
  return { ...defaultTool("bash"), nativeSandbox: { kind: "os-native", writableDirectories: ["."], homeReading: "closed" } };
}

/** What a starter has beside the file tools and a confined shell. */
interface StarterChoices {
  readonly webHosts?: readonly string[];
  readonly spillRead?: boolean;
  /** ls, glob and grep. */
  readonly search?: boolean;
  /** The to-do list, the plan and the questions of the AI. */
  readonly record?: boolean;
  /** `amc_look`. */
  readonly look?: boolean;
  readonly helpers?: boolean;
  /** Commands cannot open the secret files either. */
  readonly hide?: boolean;
  /** Commands that only look run without a question. "lines": only seven exact ones, as AMC wrote it until 28 December 2026. */
  readonly looking?: boolean | "lines";
  /** As AMC wrote it until 25 December 2026, to know such a list. */
  readonly before?: boolean;
  /** The names of secret files, when they are not the ones of that time. */
  readonly closed?: readonly string[];
}

/** The file of the coding and the regulated starter. */
export function starterToolsText({ webHosts = [], spillRead = false, search = false, record = false, look = false, helpers = false, hide = false, looking = false, before = false, closed = before ? CLOSED_BEFORE : SECRET_PATHS }: StarterChoices): string {
  const { tools } = defaultToolsConfig();
  const web = (name: string): ToolDefinition => ({ name, actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: [...webHosts] } } as ToolDefinition);
  const { nativeSandbox: fence, ...plain } = fencedCommandTool(), then: ToolDefinition = { ...plain, nativeSandbox: { kind: "os-native", writableDirectories: ["."] } };
  const command: ToolDefinition = { ...plain, ...(looking === "lines" ? { questions: { skip: [...LOOKING] } } : looking ? { questions: { looking } } : {}), nativeSandbox: { ...fence!, ...(hide ? { hiddenNames: [...SECRET_PATHS] } : {}) } };
  const config = toolsConfigSchema.parse({ tools: { ...tools, ...(before ? {} : NO_KEYS_IN_FILES), ...(hide || looking ? { version: 4 } : {}), allowedTools: [...fileToolRows(closed), ...(search ? searchRows() : []),
    ...(before ? [then] : [command, SKILLS]),
    ...(spillRead ? [{ name: "session.spill_read", actionClass: "READ_ONLY" }] : []), // HL-35, coding starter only: reads back output this session kept
    ...(spillRead && !before ? BACKGROUND_TOOLS : []),
    ...(record ? recordToolRows() : []),
    ...(look ? [LOOK] : []),
    ...(helpers ? [HELPERS] : []),
    ...(webHosts.length ? [web("web_fetch"), web("web_search")] : [])] } });
  return [
    "# amc init starter tools (P1-40). bash runs confined by the OS (Bubblewrap on Linux, Seatbelt on macOS) and has",
    "# no network: without nativeSandbox.egress every connection is denied. To let it reach a package registry, add",
    "# under bash.nativeSandbox, for example:",
    "#       egress: { allowHosts: [registry.npmjs.org, pypi.org, files.pythonhosted.org] }",
    "# then run: amc tools sign",
    "# Note: each entry covers ports 443 and 80 only; write host:port for another port.",
    ...(before ? [] : ["# homeReading: on a Mac, commands read this folder and your tools, and nothing else of your home folder.",
      "# contentGuard: AMC refuses to write what looks like a key of a known service into a file. Commands are not checked."]),
    ...(hide ? ["# hiddenNames: commands cannot open these files either. A program that reads .env when it starts then fails; take the name out here,",
      "# and out of deny.paths of the file tools, or change both on the page What an AI may do."] : []),
    ...(looking === "lines" ? ["# questions.skip: these commands only look at this folder, so they run without a question."]
      : looking ? ["# questions.looking: commands that only look at this folder run without a question, for example ls src and cat README.md."] : []),
    YAML.stringify(config)
  ].join("\n");
}

/** The default tool lists of earlier versions, by the sha256 of the file AMC wrote. */
const EARLIER_DEFAULT_LISTS: ReadonlySet<string> = new Set([
  "13314a2a6b8942d15f0124867dd7edb9537d74be3f22e7efdc3393113dcd74f3", // from 17 February 2026
  "fe830cd7ba8a30367d6e332300051ddf36820db0bef86ce34517f759ec26a9f7", // from 25 August 2026
  "5c905e75193056ed990b41424c28c79ae10920f70682141e58d9dad1b7d83549", // from 25 August 2026, until 8 November 2026
  "5a161408f4bedc309e897277cf5862afdb51e0caa013135da3b7da05f334c95f", // the starting list from 23 December 2026, without grep
  "2427c006f2fa75cc9615ecec520f598880981e0570c95aa72c3729900dc22b66", // from 25 December 2026: with grep and fewer closed names, without the to-do list, the plan and the questions of the AI
  "d18eee3399486041c3efac047b29243462adb41a699be4afa3e1a4f27223d63f", // the same with more closed names
  "31e1d60e590ed1853bd5509c2e9542541faac4641d1cd8bd7f0a896e22cf79f6", // from 25 December 2026: with the skills, without helpers
  "b1a4d76ce49dea5374eb257b418001a198186682982c96bc677e8cd0a1095369", // from 25 December 2026: with helpers, without the to-do list, the plan and the questions of the AI
  "05ce080bcf1862b3295d75736d383d3e0e83f9cdbc2eaaa378401c7822b006b8"  // from 25 December 2026: with them, without amc_look
]);
/** Whether a tool list is one that AMC wrote by itself and nobody touched. */
export const isDefaultToolList = (digest: string): boolean => EARLIER_DEFAULT_LISTS.has(digest) || digest === sha256Hex(YAML.stringify(defaultToolsConfig()));

/** The coding list for a folder that has one already, when it is an earlier list of `amc init --coding` that nobody touched; null for every other list.
 *  `hide` and `looking` stay as they are there: they are the owner's own choice, on the page What an AI may do. */
function codingListOfToday(tools: ToolsConfig, digest: string): ToolsConfig | null {
  const coding = { webHosts: tools.tools.allowedTools.find(({ name }) => name === "web_fetch")?.allow?.hostAllowlist ?? [], spillRead: true };
  // Before it searched text, before it closed more names, before it had the skills and commands in the background, before it had the list, the plan and the
  // questions of the AI, before it had `amc_look`, and before it had the helpers.
  const chat = { search: true, record: true, look: true };
  const earlier: readonly StarterChoices[] = [{ before: true }, { before: true, search: true }, { before: true, search: true, closed: SECRET_PATHS }, { search: true }, { search: true, record: true },
    chat, { ...chat, hide: true, looking: "lines" }];
  const found = earlier.find((one) => sha256Hex(starterToolsText({ ...coding, ...one })) === digest);
  return found === undefined ? null : toolsConfigSchema.parse(YAML.parse(starterToolsText({ ...coding, ...chat, helpers: true, hide: found.hide, looking: found.looking })));
}

/**
 * What an owner signs to give an existing workspace the working rules, or null when it has them. The values a person made
 * stricter stay. A tool list that somebody wrote stays too; an untouched default gives way to today's starting list, and an
 * untouched coding list keeps its shell and gets the search, `amc_look`, the helpers and the tools that only write into the record. Where
 * the approval rules ask fewer than two different people for WRITE_HIGH, that kind stays as it is. `kinds` are the kinds
 * whose rule changes.
 */
export function missingWorkingRules(now: { readonly policy: ActionPolicy; readonly tools: ToolsConfig; readonly toolsDigest: string | null; readonly approvals: ApprovalPolicy;
  readonly firewall: boolean }): { readonly policy: ActionPolicy; readonly tools: ToolsConfig; readonly firewall: boolean; readonly kinds: readonly ActionClass[] } | null {
  const sending = approvalRuleForAction(now.approvals, "WRITE_HIGH");
  const policy = withWorkingYes(now.policy, sending.requiredApprovals >= 2 && sending.requireDistinctUsers ? WORKING_KINDS : ["WRITE_LOW"]);
  const tools = now.toolsDigest !== null && isDefaultToolList(now.toolsDigest) ? startingToolsConfig()
    : (now.toolsDigest === null ? null : codingListOfToday(now.tools, now.toolsDigest)) ?? now.tools;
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
