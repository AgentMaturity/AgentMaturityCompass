import { basename } from "node:path";
import { cleanLabel } from "../utils/untrustedFence.js";
import type { NativeCommandHookEvent, NativeCommandHookHandler } from "./nativeCommandHookConfig.js";

/** A hook as one sentence, for a person who never opened the file: when AMC runs it, which program, and what it may do. */
const DOES: Readonly<Record<string, string>> = {
  "fs.read": "reads a file", "fs.write": "writes a file", "fs.edit": "changes a file", apply_patch: "changes files with a patch",
  ls: "lists a folder", glob: "looks for files", grep: "searches in files", bash: "runs a command", job_start: "starts a command in the background",
  terminal_open: "opens a terminal", terminal_send: "types into a terminal",
  web_fetch: "opens a web page", web_search: "searches the web", ask_user: "asks you something", "skill.load": "starts a skill",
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
  const { event, matcher } = handler, program = programOf(handler);
  switch (event) {
    case "PreToolUse": return `Before the AI ${does(matcher)}, AMC runs ${program}. It may refuse.`;
    case "PostToolUse": return `After the AI ${does(matcher)}, AMC runs ${program}. It cannot refuse.`;
    case "PermissionRequest": return `When AMC checks whether a person has to say yes, it runs ${program}. It may refuse, or ask a person.${tokensOf(matcher).length === 0 ? "" : ` Only when the AI ${does(matcher)}.`}`;
    default: return `${WHEN[event]!} AMC runs ${program}. ${event === "UserPromptSubmit" ? "It may refuse." : "It only watches."}${IGNORES.includes(event) || tokensOf(matcher).length === 0 ? "" : ` Only for ${tokensOf(matcher).join(", ")}.`}`;
  }
}
