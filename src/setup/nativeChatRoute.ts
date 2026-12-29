import { resolve } from "node:path";
import { checkToolsetReadiness, type ToolsetReadiness } from "../agent/agentToolset.js";
import { parseRunLimits } from "../agent/runLimits.js";
import { approvalModeGatedClasses, parseApprovalMode } from "../approvals/approvalModes.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { fineArgs, fineFlags } from "../cli/fineFlags.js";
import { ADVICE_ONLY, planTools } from "../a4/planTools.js";
import { onlyTools } from "../cli/onlyTools.js";
import { isActionClass } from "../governor/actionCatalog.js";
import type { ActionClass } from "../types.js";
import { chatWithoutMcp, mcpForChat, type ChatServers, type McpForChat } from "../mcp/mcpForChat.js";
import { mcpWordsInChat } from "../mcp/mcpNeeds.js";
import { McpKeptOff, mergeScopedMcpSelection } from "../mcp/mcpScopes.js";
import { chatApprovalMode, chatCommandLimits, chatDefaults, chatHelpers, chatRoom, chatSummary, usualLimits, usualSteps, usualThinking } from "./nativeChatDefaults.js";
import type { ChatSettings } from "./nativeChatInput.js";
import { renderNativeGuideCommand, type NativeFirstUseGuide } from "./nativeFirstUseGuide.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";
import { costsNothing } from "./starterWords.js";
import { knowsPrice } from "../settings/chat/limits.js";
import { assertMonth, monthStop, withMonth } from "../studio/personMonth.js";
import { littleRoom } from "../llm/modelAbilities.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { NativeMcpConfigError, reviewNativeMcpConfigurations, type ReviewedNativeMcpServer } from "./nativeMcpConfig.js";
import type { resolveNativeValidationSelection } from "./nativeValidationConfig.js";

/**
 * Where the questions of a chat go and under which limits: the AI, its company and key, the tools, what asks first. It is read
 * whole from the choices of the person, at the start and again when the chat goes on with another AI or with an old chat.
 * Nothing in it is changed afterwards.
 */
export interface ChatRoute {
  /** The choices of the person with the defaults filled in. */
  readonly options: NativeChatOptions;
  readonly guide: NativeFirstUseGuide;
  /** The address that gets the questions: the typed one, the one of the workspace, or the usual one of the company. */
  readonly goesTo: string;
  readonly provider: string;
  readonly model: string;
  /** `none`, `echo` or `workspace`. */
  readonly tools: string;
  /** With `--only-tools`: everything that this chat has. */
  readonly onlyTools: readonly string[] | null;
  readonly maxSteps: string;
  readonly maxTokens: string;
  readonly approvalMode: string | null;
  readonly approvalClass: string | undefined;
  readonly approvalRisk: string;
  /** The mode asks a person first, so this terminal gets its requests. */
  readonly modeGated: boolean;
  readonly gateActive: boolean;
  /** The tool servers that the person named by hand. They stay for the whole chat. */
  readonly mcpArgs: readonly string[];
  readonly namedMcp: readonly string[];
  /** The ones that are on, or that the chat began with (src/mcp/mcpForChat.ts). Their switches are not in `args`. */
  readonly mcp: McpForChat;
  /** The ones that this chat goes on with, also while a choice such as planning keeps them out. */
  readonly servers: ChatServers;
  /** This AI takes pictures. */
  readonly sees: boolean;
  /** Words for the person about this choice. */
  readonly notes: readonly string[];
  /** What of the choices for this chat does not count with this AI. */
  readonly aiNotes: readonly string[];
  /** Every limit of this chat, also one in dollars that does not count while its AI costs nothing. With a paid one it counts again. */
  readonly stops: readonly string[] | undefined;
  /** The switches for each question, without those of `mcp`. */
  readonly args: readonly string[];
  /** The same with other limits (`--stop`): what is left of the person's month can be less. */
  readonly argsWith: (stop: readonly string[] | undefined) => readonly string[];
  readonly validationArgs: readonly string[];
  /** What `--session` and `--continue` take over later (nativeChatInput.ts); the rest stays on the resume line. */
  readonly settings: ChatSettings;
  /** The command that goes on from this chat in a copy without its limits. */
  readonly freshCopy: (sessionId: string) => string;
}

export interface ChatRouteInput {
  readonly workspace: string;
  /** What the person typed, with the saved choices of an old chat and those of a preset. */
  readonly options: NativeChatOptions;
  readonly guide: NativeFirstUseGuide;
  /** The tool level of an old chat. It stands in for the default, never for the person's choice, so its approval gate stays. */
  readonly savedTools: string | undefined;
  /** Explicit limits override the copied chat and the person's usual stops. */
  readonly own?: Pick<NativeChatOptions, "stop" | "maxSteps">;
  /** An open chat that goes on with other choices: its number, null before its first answer, and its limits (`ChatRoute`). */
  readonly before?: Pick<ChatRoute, "stops"> & { readonly id: string | null };
  /** What the person typed beside a mode, before the preset's values came in: refused there, a preset's is replaced. One object
   *  for the whole chat: a later read knows by it that the chat is open. */
  readonly explicitApproval: { readonly tools: string | undefined; readonly risk: string | undefined };
  readonly validation: ReturnType<typeof resolveNativeValidationSelection>;
  /** The tool programs that this chat goes on with; undefined for a new chat, which takes those of today, null when nobody knows. */
  readonly servers: ChatServers | null | undefined;
  /** A preset brought its own list of tools. */
  readonly fixedTools: boolean;
  /** The preset and what was typed beside it, as switches. */
  readonly presetArgs?: readonly string[];
}

/** These tool servers, reviewed. The run child repeats the review against the forwarded pins before any server starts. */
function namedServers(workspace: string, tools: string, asks: ActionClass | null, paths: readonly string[], pins: readonly string[] | undefined): readonly ReviewedNativeMcpServer[] {
  if (tools !== "workspace" || asks === null) {
    throw new NativeMcpConfigError("MCP chat needs the tools of this folder (--tools workspace) and a way of asking (--approval-mode default, or --approve-tools). Catalog discovery and grant review are separate explicit steps.");
  }
  return reviewNativeMcpConfigurations(paths, pins, workspace, asks);
}

/** The limits for the next question, with what is left of the person's month among them. Throws when nothing is left. `sessionId` null: a new chat. */
export function stopsThisMonth(workspace: string, { options, provider, model }: ChatRoute, sessionId: string | null): readonly string[] | undefined {
  const person = terminalPerson(workspace);
  assertMonth(workspace, person, provider);
  return withMonth(options.stop, monthStop(workspace, person, { provider, model }, sessionId));
}

/** The chats that have a route. They are open, so there a sentence names `/mcp` and not the command of the terminal. */
const openChats = new WeakSet<ChatRouteInput["explicitApproval"]>();

const inDollars = (condition: string): boolean => condition.startsWith("max-cost-usd:");

/**
 * The command for a copy of this chat that begins like a new one with this AI. Tools that the chat does not have stay away, and
 * what the person typed about asking stays. An open chat goes on without its limits, a start with the ones that were typed for it.
 */
function freshCopy({ workspace, options, guide, savedTools, explicitApproval, own, presetArgs = [] }: ChatRouteInput, id: string): string {
  const start = openChats.has(explicitApproval) ? undefined : own, tools = options.tools ?? savedTools;
  const flags = [["--ai", guide.model === null ? guide.provider : `${guide.provider}/${guide.model}`], ["--agent", options.agentId], ["--tools", tools === "workspace" ? undefined : tools], ["--only-tools", options.onlyTools],
    ["--approval-mode", options.approvalMode], ["--approve-tools", explicitApproval.tools], ["--approve-risk", explicitApproval.risk],
    ["--base-url", options.baseUrl], ["--credential", options.credential], ["--credentials-file", options.credentialsFile], ["--credentials-home", options.credentialsHome],
    ...(start?.stop ?? []).map(one => ["--stop", one] as const), ["--max-steps", start?.maxSteps]] as const;
  const plan = start === undefined || options.plan === undefined ? [] : [options.plan ? "--plan" : "--no-plan"];
  return renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "chat", "--fork-from", id, ...flags.flatMap(([flag, value]) => value == null ? [] : [flag, value]), ...plan, ...(options.mcp === false ? ["--no-mcp"] : []), ...presetArgs] });
}

/**
 * Which of these limits count. One in dollars needs an AI whose price AMC knows. An AI that costs nothing answers without it,
 * and `note` says so. When a chat goes on with any other one, nothing goes out before the person chose. The first chat of a
 * start, and a limit that is typed with the AI at the start, stay as they are.
 */
function limitsThatCount(input: ChatRouteInput, stop: readonly string[] | undefined): Pick<ChatRoute, "stops"> & { readonly stop: readonly string[] | undefined; readonly note?: string } {
  const { workspace, options, guide, own, before } = input, provider = guide.provider!, model = guide.model!, open = openChats.has(input.explicitApproval);
  const id = options.session ?? (before === undefined ? options.forkFrom : before.id), dollars = stop?.find(inDollars) ?? (id ? before?.stops?.find(inDollars) : undefined);
  if (dollars === undefined || knowsPrice({ provider, model }) || (!open && (!id || own?.stop?.some(inDollars)))) return { stop, stops: stop };
  const usd = dollars.slice(dollars.indexOf(":") + 1), limit = `your limit of ${usd} dollar${usd === "1" ? "" : "s"}`, others = stop?.filter(one => !inDollars(one)) ?? [];
  const free = provider === "stub" ? "Made-up answers cost nothing" : costsNothing(workspace, { provider, model, guide }) ? "This AI runs on this computer and costs nothing" : null;
  if (free !== null) return { stop: others, stops: [dollars, ...others], note: `${free}, so ${limit} does not count here.` };
  if (!id || options.session !== undefined) return { stop, stops: stop };
  const [another, then] = open ? ["/model", ". Type /exit and then"] : ["--ai", ""];
  throw new Error(`AMC knows no price for this AI, so it cannot keep ${limit}. Nothing was sent to it. Choose another AI with ${another}, or go on in a copy without the limits of this chat${then}:\n  ${freshCopy(input, id)}`);
}

/** Reads the route, or throws with the words that the person sees. */
export function readChatRoute(input: ChatRouteInput): ChatRoute {
  const { workspace, guide, validation, explicitApproval } = input, provider = guide.provider!, model = guide.model!, notes: string[] = [];
  const computed = chatDefaults(workspace, provider, guide.model);
  const defaults = input.savedTools === undefined ? computed : { ...computed, tools: input.savedTools };
  const advice = input.options.tools === undefined && defaults.tools === "workspace" && planTools(workspace, guide.agentId)?.length === 0;
  if (advice) notes.push(ADVICE_ONLY);
  const tools = advice ? "none" : input.options.tools ?? defaults.tools;
  if (!["none", "echo", "workspace"].includes(tools)) throw new Error("Choose --tools none, echo, or workspace.");
  const copy = input.options.forkFrom === undefined ? undefined : input.own;
  const start = copy === undefined ? input.options : { ...input.options, stop: copy.stop, maxSteps: copy.maxSteps };
  const maxSteps = usualSteps(workspace, start, provider, input.options.maxSteps), typedStops = parseRunLimits(input.options.stop);
  if (!typedStops.ok) throw new Error(typedStops.reason);
  const ai = { provider, model: guide.model, tools, agentId: guide.agentId }, usual = usualThinking(workspace, input.options, ai);
  const commands = chatCommandLimits(workspace, input.options.asBegun ? input.options : { ...input.options, forkFrom: undefined });
  // A limit in dollars that was typed with --set began this chat, so it stands in `before`. Here it would only refuse an AI without a price.
  const set = input.before?.id && !knowsPrice({ provider, model }) ? start.set?.filter(one => one.split("=")[0]!.trim() !== "chat.stop-usd") : start.set;
  const limits = usualLimits(workspace, { ...start, set }, { ...ai, workspace }, copy === undefined ? undefined : input.options.stop), { stop, stops, note } = limitsThatCount(input, limits.stop);
  let options: NativeChatOptions = { ...input.options, ...usual.flags, ...commands, ...limits, stop };
  const helped = chatHelpers(workspace, input.options, tools);
  if (helped.note !== undefined) notes.push(helped.note);
  const little = littleRoom(provider, model);
  if (little !== null) notes.push(little);
  options = { ...options, thinkingSummary: options.thinkingSummary ?? chatSummary(workspace, input.options, ai), helpers: helped.helpers };
  const maxTokens = chatRoom(workspace, guide.agentId, { provider, model }, options);
  const defaultedMode = chatApprovalMode(options, defaults);
  if (defaultedMode !== undefined) options = { ...options, approvalMode: defaultedMode };
  if (![maxTokens, maxSteps].every(value => /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)))) throw new Error("--max-tokens and --max-steps must be positive integers.");
  // Each turn's run child applies the same rules; checked here so a refusal comes before the first turn, not during it.
  paramsFor(provider, Number(maxTokens), { ...options, tools, model: guide.model ?? undefined, workspace, agentId: guide.agentId });
  const to = nativeRouteFor(provider, { ...options, ...(guide.baseUrl === null ? {} : { baseUrl: guide.baseUrl }), ...(guide.credential === null ? {} : { credential: guide.credential.ref }) }, guide.model ?? undefined, workspace);
  const mode = options.approvalMode === undefined ? undefined : parseApprovalMode(options.approvalMode);
  if (mode !== undefined && !mode.ok) throw new Error(mode.reason);
  if (mode !== undefined && (explicitApproval.tools !== undefined || explicitApproval.risk !== undefined)) {
    throw new Error("--approval-mode composes its own gate; it cannot be combined with --approve-tools or --approve-risk.");
  }
  // As `agent-loop run`: an explicit mode replaces a preset's approveTools gate (docs/APPROVALS.md precedence).
  const approvalClass = mode === undefined ? options.approveTools?.trim().toUpperCase() : undefined;
  const approvalRisk = (mode === undefined ? options.approveRisk ?? "high" : "high").trim().toLowerCase();
  if (mode !== undefined && options.approveTools !== undefined) notes.push(`Approval mode ${mode.mode} replaces the preset's approveTools ${options.approveTools}.`);
  // A mode other than plan composes a gate in the child run, so this terminal reviews its requests too.
  const modeGated = mode !== undefined && approvalModeGatedClasses(mode.mode) !== null;
  // plan simulates every call outside READ_ONLY; a mode or class gate asks a person first.
  const gateActive = modeGated || approvalClass !== undefined || mode?.mode === "plan";
  if ((approvalClass !== undefined && !isActionClass(approvalClass)) || !["low", "medium", "high", "critical"].includes(approvalRisk) || (options.approveRisk !== undefined && approvalClass === undefined)) {
    throw new Error("Choose a valid --approve-tools action class and --approve-risk low, medium, high, or critical.");
  }
  const words = openChats.has(explicitApproval) ? mcpWordsInChat : (said: string): string => said;
  try { options = { ...options, ...mergeScopedMcpSelection({ ...options, mcp: options.mcp === false ? undefined : options.mcp }, workspace), mcp: options.mcp }; }
  catch (error) { throw error instanceof McpKeptOff ? new McpKeptOff(words(error.message), error.code) : error; }
  if (options.mcpConfigSha256 !== undefined && options.mcpConfig === undefined) throw new Error("--mcp-config-sha256 requires --mcp-config.");
  const picked = onlyTools(workspace, options.onlyTools, { agentId: guide.agentId, toolMode: tools, preset: input.fixedTools, delegate: options.delegate === true,
    mcp: (options.mcpConfig ?? []).length > 0, code: false, checks: validation?.checks });
  if (typeof picked === "string") throw new Error(picked);
  const asksPerson = modeGated || approvalClass !== undefined, reviewClass = approvalClass !== undefined && isActionClass(approvalClass) ? approvalClass : "WRITE_HIGH";
  let named: readonly ReviewedNativeMcpServer[] = [];
  try { if (options.mcpConfig !== undefined && options.mcpConfig.length > 0) named = namedServers(workspace, tools, asksPerson ? reviewClass : null, options.mcpConfig, options.mcpConfigSha256); }
  catch (error) { throw error instanceof NativeMcpConfigError ? error : new Error("MCP chat preflight refused before server startup."); }
  const mcpArgs = named.flatMap(({ config }) => ["--mcp-config", config.path, "--mcp-config-sha256", config.sha256]);
  const chosen = mcpForChat({ workspace, credentialsHome: options.credentialsHome, began: input.servers, approvalClass: reviewClass,
    without: options.mcp === false ? "" : picked !== undefined ? "This chat has its own list of tools, so tool programs stay out." : chatWithoutMcp({ tools, toolsTyped: input.options.tools !== undefined, fixedTools: input.fixedTools, onlyPlans: mode?.mode === "plan", asks: asksPerson }),
    typed: { paths: options.mcpConfig ?? [], pins: options.mcpConfigSha256 } });
  if (chosen.stop !== null) throw new Error(words(chosen.stop));
  // The chat prints these lines when it is open, also the first ones.
  const mcp: McpForChat = { ...chosen, says: chosen.says.map(mcpWordsInChat) };
  // Checked before the first task: each turn's run refuses a workspace that is not ready, and chat would stop there. Servers
  // named by hand and delegation add tools only the run knows, so those chats are left to the run's own check.
  const readiness: ToolsetReadiness | null = tools === "workspace" && mcpArgs.length === 0 && options.delegate !== true ? checkToolsetReadiness(workspace, { additionalCapabilities: mcp.reviewed.flatMap(({ review }) => review.capabilities) }) : null;
  if (readiness !== null && !readiness.ready) {
    throw new Error(["Workspace tools are not ready in this folder, so chat did not start:", ...readiness.blockers.map(line => `  - ${line}`),
      "Run the command on each line above, then start chat again (a new folder set up with `amc init --coding` has all of these). To chat without tools, start again with --tools none."].join("\n"));
  }
  const credentialFile = guide.nextAction!.argv[guide.nextAction!.argv.indexOf("--credentials-file") + 1]!;
  const validationArgs = validation === undefined ? [] : ["--validation-config", resolve(options.validationConfig!), "--validation-config-sha256", validation.configSha256,
    ...validation.checks.flatMap(check => ["--validate", check.id]), ...(validation.repair === undefined ? [] : ["--validation-repair", JSON.stringify(validation.repair)])];
  // The file pin preserves credential lookup, not the independently selected
  // shared skill root. Keep both on every child and on the printed resume.
  const argsWith = (stop: readonly string[] | undefined) => ["--agent", guide.agentId, "--provider", provider, ...(guide.baseUrl === null ? [] : ["--base-url", guide.baseUrl]), "--model", model,
    ...(options.credentialsHome === undefined ? [] : ["--credentials-home", options.credentialsHome]), "--credentials-file", credentialFile,
    ...(guide.credential === null ? [] : ["--credential", guide.credential.ref]),
    "--tools", tools, ...(options.onlyTools === undefined ? [] : ["--only-tools", options.onlyTools]), "--max-steps", maxSteps, "--max-tokens", maxTokens, ...(options.unsafeUnconfinedShell === true ? ["--unsafe-unconfined-shell"] : []),
    ...(options.webSearchSearxng === undefined ? [] : ["--web-search-searxng", options.webSearchSearxng]),
    ...([["--effort", options.effort], ["--thinking", options.thinking], ["--reasoning-effort", options.reasoningEffort], ["--thinking-budget", options.thinkingBudget],
      ["--command-minutes", options.commandMinutes], ["--command-output-kb", options.commandOutputKb],
      ["--cache-retention", options.cacheRetention], ["--max-retries", options.maxRetries], ["--retry-max-delay", options.retryMaxDelay],
      ["--retry-max-provider-delay", options.retryMaxProviderDelay], ["--patience", options.patience], ["--thinking-summary", options.thinkingSummary]] as const).flatMap(([flag, value]) => value === undefined ? [] : [flag, value]),
    ...(options.fast === true ? ["--fast"] : []), ...fineArgs(options),
    // Each turn's child run validates these; they are forwarded verbatim, never defaulted here.
    ...(options.contextWindow === undefined ? [] : ["--context-window", options.contextWindow]),
    ...(options.compactThreshold === undefined ? [] : ["--compact-threshold", options.compactThreshold]),
    ...(options.keepRecentSteps === undefined ? [] : ["--keep-recent-steps", options.keepRecentSteps]),
    ...(options.autoSummary === false ? ["--no-auto-summary"] : []), ...(options.autoCompact === false ? ["--no-auto-compact"] : []),
    ...(stop ?? []).flatMap(condition => ["--stop", condition]),
    ...(approvalClass === undefined ? [] : ["--approve-tools", approvalClass, "--approve-risk", approvalRisk]),
    ...(mode === undefined ? [] : ["--approval-mode", mode.mode]), ...mcpArgs, ...validationArgs,
    ...(options.verifyOnStop === false ? ["--no-verify-on-stop"] : [])];
  // The stand-in model takes no --model, --base-url or --credential (its guide refuses them).
  const settings = Object.fromEntries(Object.entries({ provider, ...(provider === "stub" ? {} : { model }), tools, onlyTools: options.onlyTools, maxSteps, maxTokens,
    effort: options.effort, thinking: options.thinking, reasoningEffort: options.reasoningEffort, thinkingBudget: options.thinkingBudget, commandMinutes: options.commandMinutes, commandOutputKb: options.commandOutputKb, cacheRetention: options.cacheRetention,
    maxRetries: options.maxRetries, retryMaxDelay: options.retryMaxDelay, retryMaxProviderDelay: options.retryMaxProviderDelay, patience: options.patience, thinkingSummary: options.thinkingSummary, helpers: options.helpers, ...fineFlags(options),
    contextWindow: options.contextWindow, compactThreshold: options.compactThreshold, keepRecentSteps: options.keepRecentSteps,
    autoSummary: options.autoSummary === false ? false : undefined, autoCompact: options.autoCompact === false ? false : undefined, stop: stops?.length ? stops.join(" ") : undefined,
    servers: mcp.kept.length === 0 ? undefined : mcp.kept
  }).filter(([, value]) => value !== undefined)) as ChatSettings;
  openChats.add(explicitApproval);
  return { options, guide, goesTo: to.baseUrl, provider, model, tools, onlyTools: picked?.names ?? null, maxSteps, maxTokens, approvalMode: mode?.mode ?? null, approvalClass, approvalRisk, modeGated, gateActive, mcpArgs, namedMcp: named.map(({ config }) => config.config.server.id), mcp, servers: mcp.kept.length === 0 ? input.servers ?? [] : mcp.kept, sees: to.adapter.capabilities?.features["image-input"] === "supported", notes, aiNotes: [note, usual.note].filter(line => line !== undefined), stops, args: argsWith(options.stop), argsWith, validationArgs, settings, freshCopy: id => freshCopy(input, id) };
}
