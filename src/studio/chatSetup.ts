/**
 * A whole set-up under one name in a chat of the browser (docs/HELPERS.md): the AI, its tools, its words, its steps, its
 * helpers, how hard it thinks and when a person is asked. The page names the set-up and the fingerprint that the person
 * saw. Every value comes from the signed file (src/presets/agentPresets.ts), never from the page. One chat can be stricter
 * than its set-up and never looser. The words are read again whenever the program of the chat starts.
 */
import { MOST_STEPS } from "../agent/answerSteps.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { parseSubagentStopConditions } from "../agent/subagentStopConditions.js";
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";
import { isTrialOnlyProvider, STUDIO_TRIAL_PROVIDERS } from "../llm/studioProviders.js";
import { presetCompositionDigest, readPresets, SETUP_ASKING, type AgentPreset } from "../presets/agentPresets.js";
import type { Choices } from "../settings/chatSettings.js";
import { settingAt, type SettingId } from "../settings/register.js";
import { inWords, type SettingValue } from "../settings/settingTypes.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NATIVE_DEFAULT_SYSTEM_PROMPT } from "./nativeTaskContext.js";
import { chosenSteps } from "./nativeTaskSettings.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskStartRequest } from "./nativeTaskTypes.js";

/** AMC writes these names by itself, for agents that it builds. */
export const MANAGED_SETUP = /^(?:evolve-|a4-)/;
const READS = "READ_ONLY", MINUTE = 60_000;

/** A set-up as a chat of the browser uses it. `words` goes to its owner and to the AI, and to nobody else. */
export interface ChatSetup {
  readonly name: string; readonly about: string; readonly fingerprint: string;
  readonly provider: NativeTaskStartRequest["provider"]; readonly model: string | null; readonly tools: "none" | "workspace";
  readonly toolNames: readonly string[] | null; readonly toolsDigest: string | null;
  readonly maxSteps: number | null; readonly maxTokens: number | null;
  readonly asking: typeof SETUP_ASKING[number] | null; readonly settings: Choices; readonly words: string | null;
}

/** The set-up for a chat, or null when it needs something that only the terminal has. */
export function chatSetup(preset: AgentPreset): ChatSetup | null {
  const { delegate, providerId, tools = "none" } = preset, helpers = delegate?.enabled === true;
  const provider = STUDIO_TRIAL_PROVIDERS.find(id => id === providerId), stops = parseSubagentStopConditions(delegate?.stopConditions);
  if (MANAGED_SETUP.test(preset.id) || provider === undefined || isTrialOnlyProvider(provider) || tools === "echo" || preset.toolMode === "code" || preset.fallbacks || preset.compaction) return null;
  if (helpers && (delegate.provider !== undefined && delegate.provider !== "in-process" || delegate.timeoutMs !== undefined || delegate.maxActiveChildren === 0 || !stops.ok || stops.maxTurns !== undefined || tools !== "workspace")) return null;
  const may = delegate?.scope === undefined ? "chat" : delegate.scope.every(kind => kind === READS) ? "read" : null;
  if (helpers && may === null) return null; // a chat has these two only
  const limit = (id: SettingId, value: number | undefined): Choices => {
    const { control } = settingAt(id);
    return value === undefined || control.kind !== "number" ? {} : { [id]: Math.min(control.max, Math.max(control.min, Math.floor(value))) };
  };
  return { name: preset.id, about: preset.description, fingerprint: presetCompositionDigest(preset), provider, tools,
    model: providerId === STUB_PROVIDER_ID ? null : preset.model, toolNames: preset.toolNames ?? null, toolsDigest: preset.toolsDigest ?? null,
    maxSteps: preset.maxSteps ?? null, maxTokens: preset.maxTokens ?? null, words: preset.persona ?? null,
    // approveTools alone asks before every tool, so that is what a chat does too.
    asking: tools !== "workspace" ? null : preset.approvalMode ?? (preset.approveTools === undefined ? null : "untrusted"),
    settings: { ...limit("chat.steps", preset.maxSteps), ...(preset.effort === undefined ? {} : { "chat.effort": preset.effort }), "chat.helpers": helpers,
      // A set-up with words of its own answers as those say, like a signed persona in the terminal: no way of answering is added.
      ...(preset.persona === undefined ? {} : { "chat.style": "normal" }),
      ...(helpers ? { "chat.helpers.may": may!, "chat.helpers.effort": "chat", ...limit("chat.helpers.at-once", delegate.maxActiveChildren), ...limit("chat.helpers.minutes", stops.ok && stops.timeoutMs !== undefined ? stops.timeoutMs / MINUTE : undefined) } : {}) } };
}

/** What the set-up lets one chat choose: less than it says, never more. */
function looser(id: string, signed: SettingValue, asked: SettingValue): boolean {
  if (asked === signed) return false;
  if (id === "chat.helpers") return asked !== false;
  if (id === "chat.helpers.may") return asked !== "read";
  if (id === "chat.effort") { const at = (value: SettingValue): number => EFFORT_LEVELS.findIndex(level => level === value); return at(asked) < 0 || at(asked) > at(signed); }
  return typeof signed !== "number" || typeof asked !== "number" || asked > signed;
}

const refuse = (code: string, message: string, status: 400 | 409 = 409): NativeTaskServiceError => new NativeTaskServiceError(code, status, message);

/** The set-up with exactly the fingerprint that somebody saw, from the signed file as it is now. */
function signedSetup(workspace: string, { name, fingerprint }: NonNullable<NativeTaskDescriptor["setup"]>, otherwise: string): ChatSetup {
  const read = readPresets(workspace);
  if (!read.ok) throw refuse("SETUPS_NOT_SIGNED", "AMC cannot check the signed list of set-ups in .amc/agents.yaml, so no chat starts with one. An owner has to look at it.");
  const preset = read.presets.find(({ id }) => id === name), setup = preset === undefined ? null : chatSetup(preset);
  if (setup === null) throw refuse("SETUP_GONE", `There is no set-up "${name}" for chats any more. ${otherwise}`);
  if (setup.fingerprint !== fingerprint) throw refuse("SETUP_CHANGED", `The set-up "${name}" changed in the meantime. ${otherwise}`);
  return setup;
}

/** The first message of a chat with a set-up: the values of the set-up in the place of what the page sent. */
export function startWithSetup(workspace: string, actor: NativeTaskActor, input: NativeTaskStartRequest):
  { readonly input: NativeTaskStartRequest; readonly record: Pick<NativeTaskDescriptor, "setup" | "approvalMode"> } | null {
  if (input.setup === undefined) return null;
  if (!actor.pageChat || actor.demo || actor.thisComputer || input.detached) throw refuse("SETUP_CHAT_ONLY", "A set-up works in a chat of a person who signed in, and not for work in the background. Start this without it.", 400);
  const setup = signedSetup(workspace, input.setup, "Open a new chat and choose it again."), { name, tools, toolNames } = setup, without = "or start the chat without it.";
  if (input.provider !== setup.provider || (input.model ?? null) !== setup.model) throw refuse("SETUP_OTHER_AI", `The set-up "${name}" works with another AI. Choose the set-up again, ${without}`);
  if (input.tools !== tools) throw refuse("SETUP_LOOSER", `The set-up "${name}" ${tools === "workspace" ? "works with the folder" : "has no folder and no web"}. Choose the set-up again, ${without}`);
  if (toolNames !== null && setup.toolsDigest !== input.toolsDigest) throw refuse("SETUP_TOOLS_CHANGED", `The tools of this folder changed since "${name}" was signed. An owner opens it on the page Agents and signs it again.`);
  if (toolNames !== null && input.mcp) throw refuse("SETUP_LOOSER", `The set-up "${name}" has its own tools, so tool programs stay out. Switch them off for this chat, ${without}`);
  const extra = toolNames === null ? undefined : input.toolNames?.find(tool => !toolNames.includes(tool));
  if (extra !== undefined) throw refuse("SETUP_LOOSER", `The set-up "${name}" does not have the tool ${extra}. Take it out, ${without}`);
  const most = (asked: number | undefined, signed: number | null, what: string): number | undefined => {
    if (signed !== null && asked !== undefined && asked > signed) throw refuse("SETUP_LOOSER", `The set-up "${name}" allows at most ${signed} ${what}. Choose fewer, ${without}`);
    return asked ?? signed ?? undefined;
  };
  for (const [id, asked] of Object.entries(input.settings ?? {})) {
    const signed = setup.settings[id];
    if (signed === undefined || !looser(id, signed, asked)) continue;
    const { title, control } = settingAt(id as SettingId);
    throw refuse("SETUP_LOOSER", `The set-up "${name}" has "${inWords(control, signed)}" for "${title}". A chat can be stricter than its set-up, not looser.`);
  }
  const names = input.toolNames ?? toolNames ?? undefined, maxSteps = most(input.maxSteps ?? chosenSteps(input.settings), setup.maxSteps === null ? null : Math.min(setup.maxSteps, MOST_STEPS), "steps"),
    maxTokens = most(input.maxTokens, setup.maxTokens, "output tokens");
  return { input: { ...input, settings: { ...setup.settings, ...input.settings }, ...(names === undefined ? {} : { toolNames: [...names] }), ...(maxSteps === undefined ? {} : { maxSteps }), ...(maxTokens === undefined ? {} : { maxTokens }) },
    record: { setup: { ...input.setup }, ...(setup.asking === null || setup.asking === "default" ? {} : { approvalMode: setup.asking }) } };
}

/** What the program of a chat is told: the agent's own signed instructions, then the words of the set-up. */
export function withSetupWords(workspace: string, task: Pick<NativeTaskDescriptor, "setup">, systemPrompt: string | null): string | null {
  if (task.setup === undefined) return systemPrompt;
  const { words } = signedSetup(workspace, task.setup, "This chat cannot go on without it. Start a new chat.");
  return words === null ? systemPrompt : `${systemPrompt ?? NATIVE_DEFAULT_SYSTEM_PROMPT}\n\n${words}`;
}

/**
 * A chat with a set-up goes on as it is: with another AI or other settings the name would no longer be true. "Go on under the
 * new rules" works only where the set-up leaves the tools to the folder. A list of its own is signed for the older rules.
 */
export function assertSetupKept(workspace: string, parent: NativeTaskDescriptor, ai: Pick<NativeTaskDescriptor, "provider" | "model">,
  changed: { readonly settings?: Choices | undefined; readonly maxTokens?: number | undefined; readonly tools?: string | undefined; readonly newTools?: boolean | undefined }): void {
  if (parent.setup === undefined) return;
  if (ai.provider !== parent.provider || ai.model !== parent.model || changed.settings !== undefined || changed.maxTokens !== undefined || changed.tools !== undefined)
    throw refuse("SETUP_FIXED", `This chat works with the set-up "${parent.setup.name}", so its AI and its settings stay. Start a new chat for others.`);
  if (changed.newTools && signedSetup(workspace, parent.setup, "This chat cannot go on without it. Start a new chat.").toolNames !== null)
    throw refuse("SETUP_TOOLS_CHANGED", `The tools of this folder changed since "${parent.setup.name}" was signed. An owner opens it on the page Agents and signs it again. Then start a new chat with it.`);
}
