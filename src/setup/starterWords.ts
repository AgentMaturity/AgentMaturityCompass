/**
 * What a terminal chat says about itself: the first lines, and the same facts for /status. With "How much you see" on
 * Simple a person reads four short lines. What is not usual in this chat stands there for everybody. Pro has every line.
 */
import { basename } from "node:path";
import type { ToolsetReadiness } from "../agent/agentToolset.js";
import { endOfModel } from "../llm/companyModels.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { IN_ITS_CLOUD, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { hostOf, ownPlace, usualBase } from "../llm/workspaceAis.js";
import { chatRuleNotice, EARLIER_FOLDER, REVIEW_IN_CHAT } from "../rules/workingNotice.js";
import { monthLine } from "../studio/personMonth.js";
import { copyStands } from "../toolhub/folderCopy.js";
import { companyName } from "../you/aboutYouCompanies.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import type { ChatRoute } from "./nativeChatRoute.js";
import { chatScope } from "./nativeChatScope.js";

/** Everything that the first lines depend on, as it is at this moment. */
export interface ChatFacts {
  readonly workspace: string;
  readonly route: ChatRoute;
  /** What the person typed for `--tools`. */
  readonly typedTools: string | undefined;
  readonly preset: string | null;
  readonly delegate: boolean;
  /** The person let commands run outside the fence, for this start. */
  readonly unconfined: boolean;
  readonly extensions: readonly string[];
  readonly checks: readonly string[];
  /** The sentence about "plan first", while it counts. */
  readonly plan: string | null;
  readonly sessionId: string | null;
  readonly forkFrom: string | null;
  /** The copy of the folder that the chat works in, if in any. */
  readonly folderCopy: string | undefined;
}

const isLocal = (provider: string): boolean => STUDIO_LOCAL_PROVIDERS.some(id => id === provider);

/** Where the questions go. `here`: a program that runs AIs on this computer answers. An address here alone is not enough: a go-between can stand there and pass the words to a company. */
function answersWhere(workspace: string, { provider, guide }: Pick<ChatRoute, "provider" | "guide">): { readonly here: boolean; readonly host: string; readonly otherAddress: boolean } {
  const own = ownPlace(workspace, provider), base = own?.baseUrl ?? guide.baseUrl ?? usualBase(provider);
  if (base === null || !URL.canParse(base)) return { here: false, host: "", otherAddress: false };
  return { here: isLocal(provider) && isLoopbackHttp(new URL(base)), host: hostOf({ baseUrl: base }), otherAddress: own !== null || guide.baseUrl !== null };
}

/** Which AI, in the words that a person uses. */
export const aiInWords = ({ provider, model }: Pick<ChatRoute, "provider" | "model">): string => provider === "stub" ? "Made-up answers" : `${model} (${companyName(provider)})`;

/** Nobody sends a bill for this AI. One that a program here passes on to another computer can cost money. */
export const costsNothing = (workspace: string, route: Pick<ChatRoute, "provider" | "guide" | "model">): boolean =>
  answersWhere(workspace, route).here && !IN_ITS_CLOUD.test(route.model);

/** Who gets the words, and who sends a bill. */
export function whoGetsWords({ workspace, route }: Pick<ChatFacts, "workspace" | "route">): string {
  if (route.provider === "stub") return "No AI runs. AMC repeats your words, so that you can look around. /model connects an AI.";
  const { here, host, otherAddress } = answersWhere(workspace, route), company = companyName(route.provider);
  if (here) return `Your words go to ${company} on this computer${otherAddress ? `, at ${host}` : ""}. ${IN_ITS_CLOUD.test(route.model) ? `${company} sends them on into its cloud, which can cost money.` : "An AI that runs here costs nothing."}`;
  return otherAddress ? `Your words go to ${host}. It can cost money there.` : `Your words go to ${company}, and ${company} may charge you.`;
}

/** What the AI may do before somebody says yes. Every way of asking has a sentence of its own. */
export function whoSaysYes({ tools, approvalMode, approvalClass }: Pick<ChatRoute, "tools" | "approvalMode" | "approvalClass">): string {
  if (tools === "echo") return "The AI can only repeat text. It does not work with your files.";
  if (tools !== "workspace") return "The AI does not work with your files. @name adds one to a question.";
  if (approvalClass !== undefined) return `The AI may read this folder. AMC asks before steps of the kind ${approvalClass}. The signed rules decide the rest.`;
  switch (approvalMode) {
    case "default": return "The AI may read here. AMC asks before changes or commands not yet allowed.";
    case "accept-edits": return "The AI may read this folder and change files in it. AMC asks before a command runs.";
    case "untrusted": return "AMC asks before everything that the AI does here, also before it reads.";
    case "refuse": return "The AI may read this folder. What needs a yes is not done, and nobody is asked.";
    case "plan": return "The AI may only read this folder. It says what it would change.";
    default: return "The AI may work in this folder. What the signed rules allow runs without a question.";
  }
}

const UNCONFINED = "Commands run outside the fence here, with all your rights, because you started the chat that way.";

/** Who else reads here for the AI, when the person lets it send out helpers. */
function helperLines({ options: { helpers } }: ChatFacts["route"]): string[] {
  if (helpers === undefined) return [];
  const [atOnce, minutes] = helpers.split(" "), time = `up to ${minutes} minute${minutes === "1" ? "" : "s"}`;
  return [atOnce === "1" ? `The AI may send out one helper at a time, for ${time}. It only reads.` : `The AI may send out up to ${atOnce} helpers at once, for ${time} each. They only read.`];
}

function simpleLines(facts: ChatFacts, earlier?: string): string[] {
  const { workspace, route, preset, extensions, checks, plan, unconfined } = facts, { agentId } = route.guide;
  const programs = [...route.namedMcp, ...route.mcp.kept.map(({ name }) => name.slice(name.indexOf(":") + 1))];
  const month = monthLine(workspace, terminalPerson(workspace), route);
  return [
    `${aiInWords(route)} · folder ${basename(workspace)}${agentId === "default" ? "" : ` · agent ${agentId}`}`,
    whoGetsWords(facts), ...(plan !== null ? [plan] : earlier || route.provider === "stub" ? [] : [whoSaysYes(route)]),
    ...(route.onlyTools === null ? [] : [`This chat only has these tools: ${route.onlyTools.join(", ")}.`]),
    ...(unconfined ? [UNCONFINED] : []),
    ...(preset === null ? [] : [`This chat follows the signed set-up ${preset}.`]),
    ...(facts.delegate ? ["The AI may give parts of the work to helpers."] : helperLines(route)),
    ...(programs.length > 0 ? [`Tool programs in this chat: ${programs.join(", ")}. /mcp shows them.`] : []),
    ...(extensions.length > 0 ? [`Add-ons are on: ${extensions.join(", ")}.`] : []),
    ...(checks.length > 0 ? [`Checks after each answer: ${checks.join(", ")}.`] : []),
    ...(month === null ? [] : [month])
  ];
}

const proLines = (facts: ChatFacts): string[] => {
  const { workspace, route, preset, extensions, checks, plan, sessionId, forkFrom } = facts;
  return [...chatScope({ route, options: { tools: facts.typedTools, delegate: facts.delegate }, goesTo: whoGetsWords(facts), presetId: preset, extensions, checks, plan, month: monthLine(workspace, terminalPerson(workspace), route), sessionId, forkFrom }), ...helperLines(route)];
};

/** Where a chat works that has a copy of the folder, also when somebody took that copy away. */
export const inCopyWords = (workspace: string, name: string): string => copyStands(workspace, name)
  ? `This chat works in ${name}, a copy of this folder. It runs no commands there.`
  : `The copy ${name} is gone, so this chat cannot go on. You can still read it. /clear starts a new one.`;
const SOON_MS = 60 * 86_400_000;
/** One line when the company of this AI switches it off within 60 days, or already did. The page Chat says it too (chat/aiFacts.js). */
function endLine({ provider, model }: Pick<ChatRoute, "provider" | "model">): string[] {
  const ends = endOfModel(provider, model), company = companyName(provider);
  if (ends === null || (ends !== true && Date.parse(ends) - Date.now() >= SOON_MS)) return [];
  if (ends === true) return [`${company} will switch ${model} off. /model takes another AI.`];
  const day = new Date(`${ends}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  return [`${company} ${ends < new Date().toISOString().slice(0, 10) ? "switched" : "switches"} ${model} off on ${day}. /model takes another AI.`];
}

export function factLines(facts: ChatFacts, pro: boolean): string[] {
  const { workspace, route, folderCopy } = facts;
  const { earlier, warning } = chatRuleNotice(workspace, route.guide.agentId, route.tools);
  return [...(pro ? proLines(facts) : simpleLines(facts, earlier)),
    ...(earlier ? [`${EARLIER_FOLDER} ${REVIEW_IN_CHAT}`, earlier] : warning ? [warning] : []), ...endLine(route),
    ...(folderCopy === undefined ? [] : [inCopyWords(workspace, folderCopy)])];
}

/** How to type. `newLine`: the key of this person that starts a new line, or null in a terminal that cannot redraw a line. That one has fewer keys. */
export function keyLines(pro: boolean, newLine: string | null): string[] {
  if (!pro) return ["Ask here. / shows everything, /score and /a4 look at AMC, /exit leaves."];
  return [newLine === null ? "Type /help for commands. Ctrl-C asks AMC to cancel, and twice it leaves an idle chat."
    : `Type /help for commands. Tab completes them. ${newLine} starts a new line. The up arrow brings earlier questions. Shift+Tab changes the way of working. Ctrl+C stops the AI or empties the box, and twice it leaves.`,
  "Use @path to attach a file. Check the line under each answer to see whether AMC recorded it."];
}

/** The line about the fence before the first answer. Without a fence everybody reads it, else it is for Pro and /status all. */
export const fenceMatters = (pro: boolean, { shell }: Pick<ToolsetReadiness, "shell">): boolean => pro || (shell.offered && shell.boundary === null);
