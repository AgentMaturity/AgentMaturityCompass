/**
 * What a terminal chat says about itself: the first lines, and the same facts for /status. With "How much you see" on
 * Simple a person reads four short lines. What is not usual in this chat stands there for everybody. Pro has every line.
 */
import { basename } from "node:path";
import type { ToolsetReadiness } from "../agent/agentToolset.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { hostOf, ownPlace, usualBase } from "../llm/workspaceAis.js";
import { monthLine } from "../studio/personMonth.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { companyName } from "./chat-commands/model.js";
import type { ChatRoute } from "./nativeChatRoute.js";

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
}

const isLocal = (provider: string): boolean => STUDIO_LOCAL_PROVIDERS.some(id => id === provider);

/** Where the questions go. `here`: a program that runs AIs on this computer answers. An address here alone is not enough: a go-between can stand there and pass the words to a company. */
export function answersWhere(workspace: string, { provider, guide }: Pick<ChatRoute, "provider" | "guide">): { readonly here: boolean; readonly host: string; readonly otherAddress: boolean } {
  const own = ownPlace(workspace, provider), base = own?.baseUrl ?? guide.baseUrl ?? usualBase(provider);
  if (base === null || !URL.canParse(base)) return { here: false, host: "", otherAddress: false };
  return { here: isLocal(provider) && isLoopbackHttp(new URL(base)), host: hostOf({ baseUrl: base }), otherAddress: own !== null || guide.baseUrl !== null };
}

/** Which AI, in the words that a person uses. */
export const aiInWords = ({ provider, model }: Pick<ChatRoute, "provider" | "model">): string => provider === "stub" ? "Made-up answers" : `${model} (${companyName(provider)})`;

/** How Ollama names an AI that it runs in its own cloud. */
const IN_ITS_CLOUD = /[-:]cloud$/;

/** Nobody sends a bill for this AI. One that a program here passes on to another computer can cost money. */
export const costsNothing = (workspace: string, route: Pick<ChatRoute, "provider" | "guide" | "model">): boolean =>
  answersWhere(workspace, route).here && !IN_ITS_CLOUD.test(route.model);

/** Who gets the words, and who sends a bill. */
export function whoGetsWords({ workspace, route }: Pick<ChatFacts, "workspace" | "route">): string {
  if (route.provider === "stub") return "No AI runs. AMC repeats your words, so that you can look around.";
  const { here, host, otherAddress } = answersWhere(workspace, route), company = companyName(route.provider);
  if (here) return `Your words go to ${company} on this computer. ${IN_ITS_CLOUD.test(route.model) ? `${company} sends them on into its cloud, which can cost money.` : "An AI that runs here costs nothing."}`;
  return otherAddress ? `Your words go to ${host}. It can cost money there.` : `Your words go to ${company}, and ${company} may charge you.`;
}

/** What the AI may do before somebody says yes. Every way of asking has a sentence of its own. */
export function whoSaysYes({ tools, approvalMode, approvalClass }: Pick<ChatRoute, "tools" | "approvalMode" | "approvalClass">): string {
  if (tools === "echo") return "The AI can only repeat text. It does not work with your files.";
  if (tools !== "workspace") return "The AI does not work with your files. @name adds one to a question.";
  if (approvalClass !== undefined) return `The AI may read this folder. AMC asks before steps of the kind ${approvalClass}. The signed rules decide the rest.`;
  switch (approvalMode) {
    case "default": return "The AI may read this folder. AMC asks before a file changes or a command runs, unless you allowed it before.";
    case "accept-edits": return "The AI may read this folder and change files in it. AMC asks before a command runs.";
    case "untrusted": return "AMC asks before everything that the AI does here, also before it reads.";
    case "refuse": return "The AI may read this folder. What needs a yes is not done, and nobody is asked.";
    case "plan": return "The AI may only read this folder. It says what it would change.";
    default: return "The AI may work in this folder. What the signed rules allow runs without a question.";
  }
}

const UNCONFINED = "Commands run outside the fence here, with all your rights, because you started the chat that way.";

function simpleLines(facts: ChatFacts): string[] {
  const { workspace, route, preset, extensions, checks, plan, unconfined } = facts, { agentId } = route.guide;
  const month = monthLine(workspace, terminalPerson(workspace), route);
  return [
    `${aiInWords(route)} · folder ${basename(workspace)}${agentId === "default" ? "" : ` · agent ${agentId}`}`,
    whoGetsWords(facts), ...(plan !== null ? [plan] : route.provider === "stub" ? [] : [whoSaysYes(route)]),
    ...(unconfined ? [UNCONFINED] : []),
    ...(preset === null ? [] : [`This chat follows the signed set-up ${preset}.`]),
    ...(facts.delegate ? ["The AI may give parts of the work to helpers."] : []),
    ...(route.mcpArgs.length > 0 ? ["Tool programs are on. /mcp shows them."] : []),
    ...(extensions.length > 0 ? [`Add-ons are on: ${extensions.join(", ")}.`] : []),
    ...(checks.length > 0 ? [`Checks after each answer: ${checks.join(", ")}.`] : []),
    ...(month === null ? [] : [month])
  ];
}

function proLines(facts: ChatFacts): string[] {
  const { workspace, route, preset, extensions, checks, plan, sessionId, forkFrom } = facts;
  const { provider, model, guide, tools, gateActive, modeGated, approvalMode, approvalClass, approvalRisk, maxSteps, maxTokens } = route, refuses = approvalMode === "refuse";
  const asks = "When a rule asks first, read the request here. If you can decide alone, type y or n and press Enter. Otherwise a signed-in reviewer decides.";
  const month = monthLine(workspace, terminalPerson(workspace), route);
  return [
    `Chat with ${provider === "stub" ? "made-up answers" : `${model} (${provider})`} · agent ${guide.agentId}`,
    ...(guide.baseUrl === null ? [] : [`AI address: ${guide.baseUrl}`]),
    ...(guide.credential === null ? [] : [`Key name: ${guide.credential.ref}. Source: ${guide.credential.source ?? "unavailable"}. AMC has not checked access yet.`]),
    ...(preset === null ? [] : [`Signed native preset: ${preset}; changes require a new reviewed chat.`]),
    ...(facts.delegate ? ["Native in-process delegation enabled under the signed tool grant, configured scope and depth bound."] : []),
    whoGetsWords(facts),
    tools === "workspace"
      ? `Tools for this folder are on${facts.typedTools === undefined ? " (use --tools none to turn them off)" : ""}. Signed rules decide what can run. ${refuses ? "Actions that need a yes are refused." : gateActive ? "Some actions need approval." : "Allowed actions run without asking anyone."}`
      : tools === "echo" ? "The agent can repeat text. It cannot edit files here." : "No tools. The AI cannot edit files through this chat.",
    ...(approvalMode === null ? [] : [`Approval mode: ${approvalMode}${refuses ? ". What needs a yes is not done, and nobody is asked. The AI goes on without it." : modeGated ? `. ${asks}` : " (nothing executes: every call outside READ_ONLY is simulated)."}`]),
    ...(approvalClass === undefined ? [] : [`Approval required: ${approvalClass}, risk ${approvalRisk}. ${asks}`]),
    ...(route.mcpArgs.length > 0 ? ["MCP tools use each reviewed catalog and pinned config. Each turn starts and disposes its own configured servers; a changed catalog or config refuses the run. /mcp shows each mount."] : []),
    ...(extensions.length > 0 ? [`Signed native extensions: ${extensions.join(", ")}. /extensions lists their commands and reviewed digests.`] : []),
    ...(checks.length > 0 ? [`Public task checks: ${checks.join(", ")}. Existing shell permissions and approvals still apply.`] : []),
    `Limits per question: ${maxSteps} steps. Each AI answer can use up to ${maxTokens} tokens.`,
    ...(month === null ? [] : [month]),
    ...(plan === null ? [] : [plan]),
    ...(sessionId === null && forkFrom === null ? [] : [`Chat: ${sessionId ?? "new"}${forkFrom === null ? "" : `. Continues from ${forkFrom}.`}`])
  ];
}

export const factLines = (facts: ChatFacts, pro: boolean): string[] => pro ? proLines(facts) : simpleLines(facts);

/** How to type. A terminal that cannot redraw a line has fewer keys. */
export function keyLines(pro: boolean, dumb: boolean): string[] {
  if (!pro) return ["Type your question. /help shows the commands, /exit leaves."];
  return [dumb ? "Type /help for commands. Ctrl-C asks AMC to cancel or leaves an idle chat."
    : "Type /help for commands. Tab completes them. Ctrl+J starts a new line. The up arrow brings earlier questions. Ctrl+C stops the AI, empties the box or leaves.",
  "Use @path to attach a file. Check the line under each answer to see whether AMC recorded it."];
}

/** The line about the fence before the first answer. Without a fence everybody reads it, else it is for Pro and /status all. */
export const fenceMatters = (pro: boolean, { shell }: Pick<ToolsetReadiness, "shell">): boolean => pro || (shell.offered && shell.boundary === null);
