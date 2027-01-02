import { basename } from "node:path";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { CLAUDE_TOOLS } from "../skills/claudeToolNames.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { commandHookMatches, type NativeCommandHookEvent, type NativeCommandHookHandler } from "./nativeCommandHookConfig.js";

/** A hook as one sentence, for a person who never opened the file: when AMC runs it, which program, and what it may do. */
const DOES: Readonly<Record<string, string>> = {
  "fs.read": "reads a file", folder_read: "reads in another folder", "fs.write": "writes a file", "fs.edit": "changes a file", apply_patch: "changes files with a patch",
  ls: "lists a folder", glob: "looks for files", grep: "searches in files", bash: "runs a command", job_start: "starts a command in the background",
  terminal_open: "opens a terminal", terminal_send: "types into a terminal",
  web_fetch: "opens a web page", web_search: "searches the web", ask_user: "asks you something", "skill.load": "starts a skill", amc_look: "looks at what AMC knows about its agent",
  delegate: "gives work to a helper", workflow: "gives work to several helpers", acp_delegate: "gives work to another program"
};
const tokensOf = (matcher: string): readonly string[] => matcher.split("|").map(token => token.trim()).filter(token => token !== "" && token !== "*");
function does(matcher: string): string {
  const ways = [...new Set(tokensOf(matcher).map(token => Object.hasOwn(DOES, token) ? DOES[token]!
    : token.endsWith("*") ? `uses a tool whose name begins with ${token.slice(0, -1)}` : `uses the tool ${token}`))];
  if (ways.length === 0) return "uses a tool";
  if (ways.length > 5) return `uses one of ${ways.length} tools`; // the page names them under Pro
  return ways.length === 1 ? ways[0]! : `${ways.slice(0, -1).join(", ")} or ${ways.at(-1)}`;
}

const OWN_TOOLS = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(one => one.name);
export interface HookMisses {
  /** Not one of its names fits a tool that AMC has or that a connected server can have. */
  readonly all: boolean;
  readonly words: string;
}
/** The names a hook listens to that no tool of AMC has, said to a person, or null when all of them fit. A hook for tools runs only when a name fits. */
export function hookMisses({ event, matcher }: Pick<NativeCommandHookHandler, "event" | "matcher">): HookMisses | null {
  const names = matcher.split("|").map(name => name.trim()).filter(Boolean);
  if (!["PreToolUse", "PostToolUse", "PermissionRequest"].includes(event) || names.includes("*")) return null;
  const strange = names.filter(name => !OWN_TOOLS.some(tool => commandHookMatches(name, tool))), unknown = strange.filter(name => !name.startsWith("mcp_"));
  if (unknown.length === 0) return strange.length === 0 || strange.length < names.length ? null : { all: false, words: `Only a tool of a connected server can have the name ${strange.join(" or ")}.` };
  const here = unknown.flatMap(name => Object.hasOwn(CLAUDE_TOOLS, name) && CLAUDE_TOOLS[name]!.length > 0 ? [` Instead of ${name}, name ${CLAUDE_TOOLS[name]!.join(" and ")} in the hooks file.`] : []);
  return { all: unknown.length === names.length, words: `AMC itself has no tool with the name ${unknown.join(" or ")}, so this hook does not run for ${unknown.length === 1 ? "it" : "them"}.${here.join("")}` };
}

const WHEN: Readonly<Partial<Record<NativeCommandHookEvent, string>>> = {
  UserPromptSubmit: "Before your words go to the AI,", Stop: "When the AI has answered,", SessionStart: "When a chat starts,", SessionEnd: "When a chat ends,",
  SubagentStart: "When a helper starts,", SubagentStop: "When a helper is done,", PreCompact: "Before AMC shortens a long chat,", PostCompact: "After AMC shortened a long chat,",
  Notification: "When AMC asks you for a yes,"
};
/** These two run every time, whatever stands beside them in the file. */
const IGNORES: readonly NativeCommandHookEvent[] = ["UserPromptSubmit", "Stop"];
/** The program that a person wrote: the script, or the one program without words behind it. */
export const programOf = ({ argv }: Pick<NativeCommandHookHandler, "argv">): string => cleanLabel(basename(argv[1] ?? argv[0]!));

export function hookSentence(handler: Pick<NativeCommandHookHandler, "event" | "matcher" | "argv">): string {
  const { event, matcher } = handler, program = programOf(handler), never = hookMisses(handler)?.all === true;
  switch (event) {
    case "PreToolUse": return `Before the AI ${does(matcher)}, AMC runs ${program}.${never ? "" : " It may refuse."}`;
    case "PostToolUse": return `After the AI ${does(matcher)}, AMC runs ${program}. It cannot refuse.`;
    case "PermissionRequest": return `When AMC checks whether a person has to say yes, it runs ${program}.${never ? "" : " It may refuse, or ask a person."}${tokensOf(matcher).length === 0 ? "" : ` Only when the AI ${does(matcher)}.`}`;
    default: return `${WHEN[event]!} AMC runs ${program}. ${event === "UserPromptSubmit" ? "It may refuse." : "It only watches."}${IGNORES.includes(event) || tokensOf(matcher).length === 0 ? "" : ` Only for ${tokensOf(matcher).join(", ")}.`}`;
  }
}
