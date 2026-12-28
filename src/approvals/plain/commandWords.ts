/**
 * What a step does, in plain words, for the person who is asked. Made anew from the signed call each time and kept nowhere.
 * The sentences never call a step safe. Only the line of package.json is text of the project; it is data and stays one line.
 */
import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readShellCommand, type JudgedCommand } from "../../enforce/shellCommandJudge.js";
import { nativeShellSandboxPolicy } from "../../sandbox/nativeSandboxPolicy.js";
import { nativeShellReadiness } from "../../sandbox/nativeShellGate.js";
import type { ReportedCall } from "../../setup/nativeApprovalPreview.js";
import { secretRegions } from "../../shield/redaction/redactSecrets.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { insideWorkspaceNoLinks } from "../../tools/builtin/workspacePath.js";
import { visibleApprovalName } from "../../utils/terminalEscape.js";
import { deletesOrSends } from "../../rules/commandQuestions.js";
import { programWords, warningsFor } from "./words.js";

const UNKNOWN = "AMC has no words for this program. Read the command itself.";
const UNREAD = "AMC cannot read this command whole, so the rules for commands cannot stop every part of it. Say no when you do not know it.";
const PARTLY = "AMC cannot tell everything that this command does, so the rules for commands cannot stop every part of it. Read it before you answer.";
const SCRIPT = "AMC cannot see what this script does, so the rules for commands cannot stop a step in it. Read it first if you do not know it.";
const NO_FENCE = "It can reach the internet and every file of yours.";
const NO_RULES = "AMC cannot read its own rules for commands, so it cannot say what this command can reach.";
const WEB = "It opens one web page. The address itself can carry words out of this folder, so read all of it.";
const MOST = 12;

/** Programs with a version in their name (`python3.12`) have the words of the family. */
const family = (word: string): string => basename(word).toLowerCase().replace(/\.exe$/, "").replace(/^(python|pip|node|ruby|php|perl)-?[0-9.]+$/, "$1");
const bare = ({ words }: JudgedCommand): readonly string[] => {
  const at = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  return at === -1 ? [] : words.slice(at);
};

const JS = new Set(["npm", "pnpm", "yarn", "bun"]);
const DIRECT = new Map([["t", "test"], ["tst", "test"], ["test", "test"], ["start", "start"], ["stop", "stop"], ["restart", "restart"]]);
const ELSEWHERE = /^(?:-w|-C|-F|-r|--prefix.*|--workspaces?.*|--filter.*|--dir.*|--cwd.*|--recursive)$/;
const INSTALL = new Set(["install", "i", "ci"]);

/** The line in package.json that this command starts, or null when it starts none by name. */
function scriptOf([program = "", first = "", second]: readonly string[]): string | null {
  if (!JS.has(program)) return null;
  if (program === "bun" && first === "test") return null; // its own test program, not the line of package.json
  if (first === "run" || first === "run-script") return second === undefined || second.startsWith("-") ? null : second;
  return DIRECT.get(first) ?? null;
}

function scripts(workspace: string, folder: string): Record<string, unknown> | null {
  const { full } = insideWorkspaceNoLinks(workspace, join(folder, "package.json"));
  const file = lstatSync(full);
  if (!file.isFile() || file.size > 1024 * 1024) return null;
  const value = (JSON.parse(readFileSync(full, "utf8")) as { scripts?: unknown } | null)?.scripts;
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function line(name: string, text: string): string {
  if (!visibleApprovalName(text) || !visibleApprovalName(name)) return "AMC cannot show the line of package.json. Look into the file.";
  if (secretRegions(text).length > 0) return "The line of package.json looks like it holds a secret, so AMC does not show it.";
  const chars = Array.from(text);
  return `package.json says${name === "" ? "" : ` for “${name}”`}: ${chars.length <= 300 ? text : `${chars.slice(0, 300).join("")} … (${chars.length - 300} more characters)`}`;
}

/** What package.json starts for this command: the line itself, and those that npm runs before and after it. */
function projectLines(workspace: string, folder: string, moved: boolean, words: readonly string[], script: string | null): string[] {
  const install = JS.has(words[0] ?? "") && INSTALL.has(words[1] ?? "");
  if (script === null && !install) return [];
  const before = words.includes("--") ? words.slice(0, words.indexOf("--")) : words;
  if (moved || before.some((word) => ELSEWHERE.test(word))) return script === null ? [] : ["It runs in another folder, so AMC did not look up the line of package.json."];
  try {
    const all = scripts(workspace, folder), text = (name: string): string | null => all !== null && Object.hasOwn(all, name) && typeof all[name] === "string" ? all[name] : null;
    if (script === null) return ["preinstall", "install", "postinstall", "prepare"].flatMap((name) => text(name) === null ? [] : [line(name, text(name)!)]);
    const own = text(script);
    if (own === null) return ["package.json has no line with this name."];
    return [`pre${script}`, script, `post${script}`].flatMap((name) => text(name) === null ? [] : [line(name === script ? "" : name, text(name)!)]);
  } catch { return script === null ? [] : ["AMC found no package.json that it can read here."]; }
}

/** `pnpm build` and `yarn build` start a line of package.json without the word "run", when there is one with this name. */
function shortScript(workspace: string, folder: string, moved: boolean, [program = "", first = ""]: readonly string[]): string | null {
  if (moved || !["pnpm", "yarn"].includes(program) || !visibleApprovalName(first) || programWords(program, first) !== programWords(program, "")) return null;
  try { return Object.hasOwn(scripts(workspace, folder) ?? {}, first) ? first : null; } catch { return null; }
}

function oneCommand(workspace: string, folder: string, moved: boolean, command: JudgedCommand): string[] {
  const [first = "", ...rest] = bare(command);
  if (first === "") return ["It sets a value for the commands after it."];
  const program = family(first), words = [program, ...rest], script = scriptOf(words) ?? shortScript(workspace, folder, moved, words);
  const use = rest.find((word) => !word.startsWith("-")) ?? "";
  const says = script === null ? programWords(program, use) ?? UNKNOWN
    : script === "test" ? "Runs the tests of this project." : "Starts a program that stands in package.json.";
  return [says, ...warningsFor(program, rest, deletesOrSends(command.words)).map((warning) => `Careful: ${warning}`), ...projectLines(workspace, folder, moved, words, script)];
}

/** What a command can reach, from the same signed rules that its start reads. */
function reach(workspace: string): string {
  if (nativeShellReadiness(workspace).decision !== "confined") return NO_FENCE;
  try {
    const { allowHosts: sites = [], writableRoots } = nativeShellSandboxPolicy(workspace, 1_000), config = loadVerifiedToolsConfigSnapshot(workspace).config;
    const fence = config === null ? undefined : findToolDefinition(config, "bash")?.nativeSandbox, values = fence?.remote === undefined ? fence?.environmentNames ?? [] : [];
    const net = sites.length === 0 ? "It cannot reach the internet."
      : `It can reach ${sites.slice(0, 5).join(", ")}${sites.length > 5 ? ` and ${sites.length - 5} more sites that an owner allowed` : ""} and no other site.`;
    return [...(fence?.remote !== undefined ? ["It runs in a separate container and not directly on this computer."] : []),
      net, ...(values.length === 0 ? [] : [`It gets the value of ${values.slice(0, 5).join(", ")}${values.length > 5 ? ` and ${values.length - 5} more names that an owner allowed` : ""}.`]), writableRoots.length === 0 ? "It cannot change your files." : "Of your files, it can change only those in this folder."].join(" ");
  } catch { return NO_RULES; }
}

/** The line is a shell with the name of a file, and nothing else. A script from a pipe and a step among others keep the stronger words. */
function oneScript({ unread, denyOnly = [] }: ReturnType<typeof readShellCommand>): boolean {
  const [program = "", ...rest] = denyOnly.length === 1 ? denyOnly[0]!.words : [];
  return unread?.includes(" without -c,") === true && !program.includes("=") && rest.some((word) => !word.startsWith("-"));
}

function commandWords(workspace: string, command: string, folder: string): string[] {
  const reading = readShellCommand(command);
  const seen = new Set<string>();
  let moved = false;
  // `reading.commands` holds a command and then the commands that it starts, in the order of the line.
  for (const part of reading.commands) {
    for (const sentence of oneCommand(workspace, folder, moved, part)) seen.add(sentence);
    moved ||= ["cd", "pushd", "popd", "ssh"].includes(basename(bare(part)[0] ?? ""));
  }
  const parts = [...seen], kept = parts.length <= MOST ? parts : [...parts.slice(0, MOST), "This command does more than AMC lists here. Read it whole."];
  return [...kept, ...(reading.unread === null ? [] : [oneScript(reading) ? SCRIPT : reading.commands.length === 0 ? UNREAD : PARTLY])];
}

/** The sentences for this call; none for a tool whose name says it already. Never throws, and never holds up a question. */
export function plainWords(workspace: string, call: ReportedCall): string[] {
  try {
    if (call.toolName === "web_fetch") return [WEB];
    if (call.toolName !== "bash") return [];
    const args = (call.arguments ?? JSON.parse(call.rawArguments ?? "{}")) as Readonly<Record<string, unknown>>;
    if (typeof args.command !== "string") return [];
    return [...commandWords(workspace, args.command, typeof args.workdir === "string" ? args.workdir : "."), reach(workspace)];
  } catch { return []; }
}
