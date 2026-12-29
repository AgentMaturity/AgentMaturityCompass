import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { ABOUT } from "../agent/runLimits.js";
import { usualBase } from "../llm/workspaceAis.js";
import type { ChatRoute } from "./nativeChatRoute.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";

interface ChatScopeInput {
  readonly route: ChatRoute;
  readonly options: Pick<NativeChatOptions, "tools" | "delegate">;
  /** Who gets the words, and who sends a bill. */
  readonly goesTo: string;
  readonly presetId: string | null;
  readonly extensions: readonly string[];
  /** The titles of the public checks that were chosen. */
  readonly checks: readonly string[];
  /** The words about planning, null when it is off. */
  readonly plan: string | null;
  /** What is left of the person's month, null without a limit. */
  readonly month: string | null;
  readonly sessionId: string | null;
  readonly forkFrom: string | null;
}

/** Where the questions go when that is not the usual address of this AI, or null. */
export const otherAddress = ({ provider, goesTo }: Pick<ChatRoute, "provider" | "goesTo">): string | null =>
  provider === "stub" || goesTo === usualBase(provider) ? null : `AI address: ${goesTo}`;

/** The limits that the chat passes to each run. */
export function chatLimitLines({ maxSteps, maxTokens, options }: ChatRoute): string[] {
  const stops = options.stop?.filter(one => one !== ABOUT) ?? [], { commandMinutes, commandOutputKb } = options;
  const commands = [commandMinutes && `${commandMinutes} minute${commandMinutes === "1" ? "" : "s"}`, commandOutputKb && `${commandOutputKb} KB of output`].filter(Boolean);
  return [
    `Limits per question: ${maxSteps} step${maxSteps === "1" ? "" : "s"}. Each AI answer can use up to ${maxTokens} tokens.`,
    ...(stops.length ? [`Run limits: ${stops.join(", ")}.`] : []),
    ...(commands.length ? [`Limits per command: ${commands.join(", ")}.`] : [])
  ];
}

/** Every line at the start of a chat (Pro) and in `/status all`: which AI, which tools, what asks first. */
export function chatScope({ route, options, goesTo, presetId, extensions, checks, plan, month, sessionId, forkFrom }: ChatScopeInput): string[] {
  const { provider, model, guide, tools, gateActive, modeGated, approvalMode, approvalClass, approvalRisk } = route, refuses = approvalMode === "refuse";
  const lines: string[] = [], say = (line: string) => { lines.push(line); };
  say(`Chat with ${provider === "stub" ? "made-up answers" : model + " (" + provider + ")"} · agent ${guide.agentId}`);
  const address = otherAddress(route);
  if (address !== null) say(address);
  if (guide.credential !== null) say(`Key name: ${guide.credential.ref}. Source: ${guide.credential.source ?? "unavailable"}. AMC has not checked access yet.`);
  if (presetId !== null) say(`Signed native preset: ${presetId}; changes require a new reviewed chat.`);
  if (options.delegate) say("Native in-process delegation enabled under the signed tool grant, configured scope and depth bound.");
  say(goesTo);
  say(tools === "workspace"
    ? `Tools for this folder are on${options.tools === undefined ? " (use --tools none to turn them off)" : ""}. Signed rules decide what can run. ${refuses ? "Actions that need a yes are refused." : gateActive ? "Some actions need approval." : "Allowed actions run without asking anyone."}`
    : tools === "echo" ? "The agent can repeat text. It cannot edit files here."
      : "No tools. The AI cannot edit files through this chat.");
  if (route.onlyTools !== null) say(`This chat only has: ${route.onlyTools.join(", ")}.`);
  const asks = "When a rule asks first, read the request here. If you can decide alone, type y or n and press Enter. Otherwise a signed-in reviewer decides.";
  if (approvalMode !== null) say(`Approval mode: ${approvalMode}${refuses ? ". What needs a yes is not done, and nobody is asked. The AI goes on without it." : modeGated ? `. ${asks}` : " (nothing executes: every call outside READ_ONLY is simulated)."}`);
  if (approvalClass !== undefined) say(`Approval required: ${approvalClass}, risk ${approvalRisk}. ${asks}`);
  if (route.mcpArgs.length > 0) say("MCP tools use each reviewed catalog and pinned config. Each turn starts and disposes its own configured servers; a changed catalog or config refuses the run. /mcp details shows each mount.");
  const programs = route.mcp.kept.map(({ name }) => name.slice(name.indexOf(":") + 1));
  if (programs.length > 0) say(`Tool programs in this chat: ${programs.join(", ")}. See, try and switch them: /mcp. What they offer you: /${programs[0]}: and @${programs[0]}: with the Tab key. Without them: amc chat --no-mcp`);
  if (extensions.length > 0) say(`Signed native extensions: ${extensions.join(", ")}. /extensions lists their commands and reviewed digests.`);
  if (checks.length > 0) say(`Public task checks: ${checks.join(", ")}. Existing shell permissions and approvals still apply.`);
  lines.push(...chatLimitLines(route));
  if (month !== null) say(month);
  if (plan !== null) say(plan);
  if (sessionId || forkFrom) say(`Chat: ${sessionId ?? "new"}${forkFrom === null ? "" : `. Continues from ${forkFrom}.`}`);
  return lines;
}
