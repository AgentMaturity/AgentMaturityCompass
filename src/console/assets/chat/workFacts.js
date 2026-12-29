import { patternWords } from "../aiRules/patternWords.js";
import { toolOfProgram } from "./serverNames.js";

// Native calls carry a name. A result is output, never a replacement name or an argument list.
export const toolWords = {
  "fs.read": ["read", "Read", "a file"], folder_read: ["read in another folder", "Read in another folder"], "fs.write": ["change", "Changed", "a file"],
  "fs.edit": ["change", "Changed", "a file"], apply_patch: ["apply changes", "Applied changes"],
  ls: ["list files", "Listed files"], glob: ["find files", "Looked for files"], grep: ["search files", "Searched files"],
  tool_search: ["find a tool", "Looked for a tool"], memory_search: ["search notes", "Searched notes"],
  "session.spill_read": ["read saved output", "Read saved output"],
  "session.spill_inspect": ["inspect saved output", "Inspected saved output"],
  "session.spill_query": ["search saved output", "Searched saved output"],
  bash: ["run", "Ran", "a command"], web_fetch: ["open", "Opened", "a web page"], web_search: ["search the web", "Searched the web"],
  ask_user: ["ask a question", "Asked a question"], todo: ["update the list", "Updated the list"],
  plan: ["update the plan", "Updated the plan"], plan_exit: ["finish planning", "Finished planning"],
  amc_look: ["look at what AMC knows", "Looked at what AMC knows"],
  "skill.load": ["read a skill", "Read a skill"], get_goal: ["check the goal", "Checked the goal"],
  job_start: ["start a job", "Started a job"], job_list: ["list jobs", "Listed jobs"],
  job_output: ["read a job’s output", "Read a job’s output"], job_kill: ["stop a job", "Stopped a job"],
  terminal_open: ["open a terminal", "Opened a terminal"], terminal_list: ["list terminals", "Listed terminals"],
  terminal_read: ["read a terminal", "Read a terminal"], terminal_send: ["type in a terminal", "Typed in a terminal"],
  terminal_signal: ["signal a terminal", "Sent a signal to a terminal"],
  terminal_resize: ["resize a terminal", "Resized a terminal"], terminal_close: ["close a terminal", "Closed a terminal"],
  acp_delegate: ["ask another program", "Asked another program"],
  acp_delegate_permission: ["ask for permission", "Asked for permission"],
  delegate: ["ask a helper", "Asked a helper"], workflow: ["start a workflow", "Started a workflow"],
  delegate_continue: ["go on with a helper", "Went on with a helper"]
};

export function callTitle(agent, tool) {
  let action;
  if (tool === "fs.write") action = "save a file";
  else if (tool === "web_fetch") action = "read a page of the web";
  else if (["shell", "run_command"].includes(tool)) action = "run a command";
  else if (["send_email", "email.send", "mail.send", "send_message", "message.send", "post_message"].includes(tool)) action = "send a message";
  else if (Object.hasOwn(toolWords, tool)) {
    const [verb, , target] = toolWords[tool];
    action = target ? verb + " " + target : verb;
  } else action = "use " + (tool || "a tool");
  return agent + " wants to " + action;
}

const UNANSWERED = "This step needed a yes and did not get one.";
const FILE_TOOLS = ["fs.edit", "fs.write", "apply_patch"];
const simulated = step => /^SIMULATE\b/.test(step.output || "");

/* Only a step that a rule stopped has such words of AMC. In every other step they are part of a file or of what a command wrote. */

/** The earlier step that keeps this one from running, because AMC does not know how it ended; "" when there is none. */
export const waitsFor = (step) => step.refused?.by === "rule" && /^\[amc\] authorization denied: (?:blocked_by_unreconciled|possible_duplicate_of):([\w-]+)/.exec(step.output || "")?.[1] || "";

/** The pattern of the rule that kept a command from running, or "". The words of the agent behind it are left out. */
export const neverRule = (step) => step.refused?.by === "rule" && /^\[amc\] guard denied: [^\n]*?blocked by deny pattern: ([^\n]+?)(?:; the agent's command, cleaned: |\n|$)/.exec(step.output || "")?.[1] || "";

/** Whether a command stopped because it is none of the only commands that may run here. */
export const outsideList = (step) => step.refused?.by === "rule" && /^\[amc\] guard denied: [^\n]*?a command in this line is not one of the allowed commands/.test(step.output || "");

/** Whether a step wanted a file that the rules keep closed. */
export const closedFile = (step) => step.refused?.by === "rule" && /^\[amc\] guard denied: [^\n]*?path '[^\n]*' blocked by denylist/.test(step.output || "");

/** A file outside the signed list of places, distinct from a name that must stay closed. */
export const outsidePaths = (step) => step.refused?.by === "rule" && /^\[amc\] guard denied: [^\n]*?path '[^\n]*' not in allowlist/.test(step.output || "");

/** Whether AMC's filter kept a command from a web site that a person can open. A name that nobody knows is no closed site. The command could print these words itself, so they lead to a page and name nothing. */
export const siteClosed = (step) => /^bash(?:\s|$)/.test(step.text) && /^amc: blocked a network connection to (?!.* did not resolve\.)/m.test(step.output || "");

/** Whether an output says that commands start no servers here (src/sandbox/localPorts.ts). A command could print that itself too, so it only leads to the rules. */
export const serverClosed = (output) => /(?:^|\n|\\n)amc: commands start no servers here\./.test(output || "");

/** The signed rule in whose place nobody was asked before a command, or "". The engine writes it first and lets no output begin that way. */
export const byRule = (step) => /^\[amc\] Ran without a question\. Rule: ([^\n]{1,1024})\.(?:\n|$)/.exec(step.output || "")?.[1] ?? "";

/**
 * A refusal by the hooks of the folder, of the person or of the organisation. With "#3" one hook stopped the step, and its own words
 * follow. Without it AMC did not run the hooks at all, for example because somebody changed them. The hooks that the person keeps
 * for all folders are known by the first words then (loadPersonHooks and staleFiles in src/extensions).
 */
function byHook(reason) {
  const [, one, said] = /^\[amc: hook refusal [^\n]*\n(?:hooks\.json sha256 \S+|managed-floor: [^\n]*?)( \w+ #\d+)?: ([\s\S]*?)\n\[amc: end of hook refusal /.exec(reason) ?? [];
  if (!said) return "";
  return one ? `A hook stopped it: “${said.length > 300 ? said.slice(0, 300) + "…" : said}”`
    : /^(?:a file of |AMC cannot use )?your hooks for all folders\b/.test(said) ? "AMC cannot use your hooks for all folders as they are now, so it stops this step. Look at them under Hooks. When they are fine there, start this chat again."
    : "AMC cannot use the hooks of this folder as they are now, so it stops every step. Look at them under Hooks.";
}

const USED_UP = { WRITE_LOW: "small changes", WRITE_HIGH: "commands" };
/** What the agent used up for today, in words; "" when that did not stop the step. */
export const usedUp = (step) => {
  const kind = step.refused?.by === "rule" && /^\[amc\] guard denied: daily tool budget exhausted for ([A-Z_]+)/.exec(step.output || "")?.[1];
  return kind ? USED_UP[kind] ?? "steps of this kind" : "";
};

/**
 * Why a step did not run, for a person; "" when AMC let it through. The signed record says that, never the words of the step,
 * because a command can print them. For a rule the engine also writes "[amc] <stage> denied: <reason>".
 */
export function stopped(step) {
  if (!step.refused) return "";
  const { by, words } = step.refused;
  if (by === "person") return words ? "Somebody said no: " + words : "Somebody said no to this step.";
  if (by === "nobody") return UNANSWERED;
  const [, stage, reason] = /^\[amc\] (visibility|approval|guard|authorization) denied: ([\s\S]+)$/.exec(step.output || "") ?? [];
  if (waitsFor(step)) return "AMC does not know how an earlier step ended, so this agent waits. Look at your files. Then an owner opens a terminal in this folder, signs in and says how it ended:";
  const unread = /requires reading "([^"\n]+)" first/.exec(reason ?? "")?.[1];
  if (unread) return `The AI had not read ${unread.split(/[\\/]/).at(-1)} in this chat. AMC lets it change a file only after it has read it.`;
  const rule = neverRule(step), never = patternWords(rule);
  // A pattern that somebody wrote by hand has no words. The page of the rules shows it.
  if (rule) return `A rule of this workspace does not allow it.${never === rule ? "" : ` Never: ${never}.`}`;
  if (outsideList(step)) return "Only some commands may run in this folder, and this one is not on the list.";
  if (closedFile(step)) return "This file is closed. An AI cannot open it with any tool for files.";
  if (outsidePaths(step)) return "This place is not open to an AI here.";
  if (usedUp(step)) return `This agent has used up its number of ${usedUp(step)} for today. An owner can make that number larger.`;
  return { approval: UNANSWERED, visibility: "This chat does not offer that tool.", guard: byHook(reason ?? "") || "A safety rule of AMC does not allow it.",
    authorization: "The rules of this workspace do not allow it." }[stage] ?? "AMC did not let this step run.";
}

/** Whether a step of this list changed a file. A set of changes that stopped in the middle did some of them. */
export const changedFiles = steps => steps.some(step => FILE_TOOLS.includes(step.text.split(" ")[0]) && !simulated(step)
  && (step.status === "completed" || /^apply_patch stopped at section /.test(step.output || "")));

/** The file that a step changed, from the first line that AMC itself writes into the result. "": none that AMC can open. */
export function fileOf(step) {
  if (!/^fs\.(?:write|edit)(?:\s|$)/.test(step.text) || step.status !== "completed") return "";
  const [, done, rest = ""] = /^(created|wrote|edited) (\S.*)$/.exec((step.output || "").split("\n", 1)[0]) ?? [];
  const path = done === "edited" ? rest.replace(/ \([^()]*\)$/, "") : rest;
  return /^[/~\\]|^[A-Za-z]:|(?:^|\/)\.\.(?:\/|$)/.test(path) ? "" : path;
}

/** What a tool program answered: its words without AMC's frame for the AI. Every other output as it is. The terminal has the same in src/mcp/mcpToolWords.ts. */
export function outputWords(output) {
  const body = /^\[amc: result of MCP tool (\S+ [0-9a-f]+); [^\n]*\]\n([\s\S]*)\n\[amc: end of result of MCP tool \1[^\n]*\]\s*$/.exec(output)?.[2];
  if (!body) return output;
  try {
    const { content, structuredContent: more } = JSON.parse(body);
    if (!Array.isArray(content) || content.length === 0 || !content.every(one => one?.type === "text" && typeof one.text === "string")) return output;
    const words = content.map(one => one.text).join("\n"), twice = [words, JSON.stringify(words)].includes(JSON.stringify(more?.result ?? more));
    return more === undefined || twice ? words : `${words}\n${JSON.stringify(more, null, 2)}`;
  } catch { return output; }
}

/** The record calls a command failed that ended with another number than 0. For a person a search that found nothing is done (src/tools/commandEnd.ts). */
export const stateOf = step => step.ended?.fine ? "completed" : step.status;

/** A helper starts without a question. Where a yes is needed, the chat waits for it (`approvals`), and the step says so. */
const HELPS = { delegate: "Asks a helper", delegate_continue: "Goes on with a helper" };
export function stepLine(step, task) {
  const status = stateOf(step), program = toolOfProgram(task, step.text.split(" ")[0]), text = program ?? step.text;
  const [name, target] = /^(\S+)\s+(.+)$/.exec(text)?.slice(1) ?? [text];
  const words = !program && Object.hasOwn(toolWords, name) ? toolWords[name] : null;
  const [verb, done, fallback] = words ?? ["use", "Used", text || "a tool"];
  const object = fallback ? " " + (words && target || fallback) : "";
  if (simulated(step)) return "Preview only · " + text;
  if (status === "completed" && !program && name === "folder_read" && step.readFolder) return `Read in ${step.readFolder}`;
  const meant = step.ended ? `. ${step.ended.words[0].toUpperCase()}${step.ended.words.slice(1)}.` : "";
  if (status === "completed") return done + object + (meant || (words && name === "bash" ? ". It ended without an error." : ""));
  if (["pending", "in_progress"].includes(status) && !program && Object.hasOwn(HELPS, name) && !task?.approvals?.length) return HELPS[name];
  if (status === "pending") return "Wants to " + verb + object;
  const end = { failed: stopped(step) ? "not allowed" : "failed", cancelled: "stopped", canceled: "stopped", in_progress: "in progress" };
  return `${verb[0].toUpperCase() + verb.slice(1)}${object} · ${Object.hasOwn(end, status) ? end[status] : "outcome unknown"}${meant}`;
}

// Use only the reviewed call. A result or an agent's description is never a command.
export function requestTitle(tool, call, task) {
  const program = toolOfProgram(task, tool);
  if (program) return "Use " + program;
  if (!call?.complete || call.withheld || call.unavailable || !Array.isArray(call.lines)) return tool;
  const first = call.lines[0] ?? "";
  const path = call.lines.find(line => line.startsWith("path: "))?.slice(6);
  const file = /^(?:New file|Change to): (.+)$/.exec(first)?.[1];
  switch (tool) {
    case "ls": return "List the files in the folder " + (path && path !== "." ? path : call.folder);
    case "fs.read": return "Read " + (path ? "the file " + path : "a file");
    case "fs.write": return file ? "Write the file " + file : "Write a file";
    case "fs.edit": return file ? "Edit the file " + file : "Edit a file";
    case "apply_patch": return "Apply these changes to files";
    case "bash": return (first.startsWith("Command: ") && !call.lines[1]?.startsWith("         ")
      ? "Run the command " + first.slice(9) : "Run the command shown below")
      + (call.lines.some(line => line.startsWith("Runs on in the background")) ? ", in the background" : "");
    case "web_fetch": return "Open a web page" + (first.startsWith("Host: ") ? " of " + first.slice(6).trim() : "");
    default: {
      const words = Object.hasOwn(toolWords, tool) && toolWords[tool];
      return words ? words[0][0].toUpperCase() + words[0].slice(1) + (words[2] ? " " + words[2] : "") : "Use " + tool + " with these arguments";
    }
  }
}

export function summary(steps) {
  const counts = new Map();
  for (const step of steps) {
    const name = step.text.split(" ")[0];
    const group = simulated(step) ? "preview" : stopped(step) ? "not allowed" : stateOf(step) !== "completed" ? "unfinished or failed"
      : name === "fs.read" ? "read" : FILE_TOOLS.includes(name) ? "change" : "";
    if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  const number = (n, word) => `${n} ${word}${n === 1 || word.endsWith("ed") ? "" : "s"}`;
  return [number(steps.length, "step"), [...counts].map(([k, n]) => number(n, k)).join(", ")].filter(Boolean).join(" · ");
}

export function planLine(text) {
  const lines = [...text.matchAll(/^\[([^\]\n]+)\]\s*(.+)$/gm)];
  let i = lines.findIndex(([, state]) => /^(in.progress|active|doing)$/i.test(state));
  if (i < 0) i = lines.findIndex(([, state]) => /^(pending|open|todo)$/i.test(state));
  return i < 0 ? "The AI’s plan" : `Step ${i + 1} of ${lines.length} · ${lines[i][2]}`;
}

export function checkWords(check) {
  if (check.timedOut) return "Ran out of time";
  if (check.status === "failed" || (Number.isInteger(check.exitCode) && check.exitCode !== 0)) return "Failed";
  return ({ passed: "Passed", pending: "Waiting", "not-requested": "Not requested", unavailable: "Unavailable" })[check.status]
    || "No result recorded";
}
