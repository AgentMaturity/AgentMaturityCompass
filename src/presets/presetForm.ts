/**
 * A whole set-up for chats under one name, in a form for the owner of a workspace (docs/HELPERS.md): its AI, its tools, its
 * words, its steps, its helpers, how hard it thinks and when it asks. It stands in the signed file `.amc/agents.yaml`,
 * which `amc chat --preset` reads too.
 *
 * A look writes nothing. It answers with the entry and the fingerprint of the whole list as it will be, and only exactly
 * that is signed. An entry that needs something that only the terminal has is listed, and nothing here changes it.
 */
import YAML from "yaml";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL } from "../agent/stubProvider.js";
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";
import { assertOwnerMode } from "../mode/mode.js";
import { keyLineIn } from "../skills/skillSteps.js";
import { MOST_STEPS } from "../agent/answerSteps.js";
import { chatChoices, type ChatAi } from "../settings/chatSettings.js";
import { settingsFrom, SettingsError } from "../settings/settingsStore.js";
import { chatSetup, MANAGED_SETUP, type ChatSetup } from "../studio/chatSetup.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { preparePresetsAsync, presetCompositionDigest, readPresets, type AgentPreset } from "./agentPresets.js";

/** What a person fills in. Null means that AMC, the AI or the person who starts the chat decides. */
export interface SetupForm {
  readonly name: string; readonly about: string; readonly words: string;
  readonly provider: string; readonly model: string | null;
  readonly folder: boolean; readonly tools: readonly string[] | null; readonly asking: "default" | "untrusted" | "plan";
  readonly steps: number | null; readonly effort: typeof EFFORT_LEVELS[number] | null;
  readonly helpers: { readonly atOnce: number; readonly minutes: number; readonly may: "read" | "chat" } | null;
  /** The entry that this one takes the place of. */
  readonly replaces: string | null;
}
/** What the workspace can do now. */
export interface SetupOffer {
  /** Whether a chat could start with this AI now, without starting one. */
  readonly connected: (ai: { readonly provider: string; readonly model: string | null }) => boolean;
  /** Whether an AI of this company can use a folder at all. */
  readonly usesFolder: (provider: string) => boolean;
  readonly tools: { readonly ready: boolean; readonly digest: string; readonly names: readonly string[] };
  readonly chatAi: (ai: ChatAi) => ChatAi;
}
export interface SetupStep { readonly name: string; readonly fingerprint: string; readonly text: string; readonly sign: (checkActor: () => void) => Promise<void> }

const MOST = 40, WORDS = 8000, NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N} ._-]{0,46}[\p{L}\p{N}])?$/u;
const refuse = (code: string, message: string, status: 400 | 409 = 400): StepRefusal => new StepRefusal(status, code, message);
const seenOf = (sha256: string | null): string => sha256 ?? "";

/** A set-up in the list. The words are only for an owner. */
export type ListedSetup = Omit<ChatSetup, "words"> & { readonly words?: string | null };
/** `terminal`: the names of the entries that need something that only the terminal has. */
export interface SetupList { readonly seen: string; readonly damaged: string | null; readonly setups: readonly ListedSetup[]; readonly terminal: readonly string[] }

export function listSetups(workspace: string, forOwner: boolean): SetupList {
  const read = readPresets(workspace);
  if (!read.ok) return { seen: "", damaged: "AMC cannot check the signature of .amc/agents.yaml, so no chat starts with a set-up from it. Look at the file, and at who changed it.", setups: [], terminal: [] };
  const all = read.presets.filter(({ id }) => !MANAGED_SETUP.test(id)).map(preset => ({ id: preset.id, setup: chatSetup(preset) }));
  return { seen: seenOf(read.sha256), damaged: null, terminal: all.flatMap(({ id, setup }) => setup === null ? [id] : []),
    setups: all.flatMap(({ setup }) => { if (setup === null) return []; const { words, ...rest } = setup; return [forOwner ? { ...rest, words } : rest]; }) };
}

/** The list as it stands, or a refusal: AMC adds nothing to a file that does not verify. */
function current(workspace: string, seen: string): readonly AgentPreset[] {
  const read = readPresets(workspace);
  if (!read.ok) throw refuse("SETUPS_NOT_SIGNED", "AMC cannot check the signed list of set-ups in .amc/agents.yaml, so it changes nothing in it.", 409);
  if (seenOf(read.sha256) !== seen) throw changedMeanwhile("SETUPS_CHANGED");
  return read.presets;
}

const ownWords = (text: string, where: string): void => {
  if (/[\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text)) throw refuse("SETUP_WORDS", `${where} hold signs that nobody can see. Type them here instead of copying them.`);
  if (keyLineIn(text) !== null) throw refuse("SETUP_HOLDS_KEY", "This looks like a key. Keep keys in Connections.");
};

function toolsOf(form: SetupForm, { tools, usesFolder }: SetupOffer): Partial<AgentPreset> {
  if (!form.folder) {
    if (form.helpers !== null || form.tools !== null || form.asking !== "default") throw refuse("SETUP_NEEDS_FOLDER", "Tools, helpers and another way of asking need the folder. Let this set-up use the folder first.");
    return { tools: "none" };
  }
  if (!usesFolder(form.provider)) throw refuse("SETUP_AI_WITHOUT_FOLDER", "This AI cannot use a folder. Choose another AI, or take the folder out.");
  if (!tools.ready) throw refuse("SETUP_FOLDER_NOT_READY", "The folder is not ready for an AI yet. An owner sets up the working rules first.", 409);
  if (form.tools === null) return { tools: "workspace", approvalMode: form.asking };
  if (form.helpers !== null) throw refuse("SETUP_TOOLS_OR_HELPERS", "A set-up with its own list of tools cannot have helpers. Give it all tools, or take the helpers out.");
  if (form.tools.length === 0) throw refuse("SETUP_NO_TOOLS", "Choose at least one tool, or give it all of them.");
  const missing = form.tools.find(name => !tools.names.includes(name));
  if (missing !== undefined) throw refuse("SETUP_TOOL_UNKNOWN", `The signed list of tools does not have ${missing}, or a chat here cannot use it.`);
  // The file wants approveTools beside a list of tools. The way of asking takes its place in every chat.
  return { tools: "workspace", toolNames: [...form.tools], toolsDigest: tools.digest, approveTools: "WRITE_HIGH", approvalMode: form.asking };
}

function presetOf(form: SetupForm, before: AgentPreset | undefined, offer: SetupOffer): AgentPreset {
  const name = form.name, about = form.about.trim() || name, words = form.words.trim();
  ownWords(name, "The name"); ownWords(about, "The words about it"); ownWords(words, "The words");
  if (words.length > WORDS) throw refuse("SETUP_WORDS", `The words may have ${WORDS.toLocaleString("en")} letters at most.`);
  if (/[\r\n\u2028\u2029]/.test(about)) throw refuse("SETUP_WORDS", "Say in one line when to use it.");
  if (!offer.connected({ provider: form.provider, model: form.model })) throw refuse("SETUP_AI_NOT_CONNECTED", "This AI is not connected. Connect it in Connections, or choose another one.", 409);
  if (form.steps !== null && form.steps > MOST_STEPS) throw refuse("SETUP_STEPS", `One answer may take at most ${MOST_STEPS} steps.`);
  const preset: AgentPreset = { id: name, description: about, providerId: form.provider, model: form.provider === STUB_PROVIDER_ID ? STUB_PROVIDER_MODEL : form.model!, toolMode: "native",
    ...(form.steps === null ? {} : { maxSteps: form.steps }), ...(before?.maxTokens === undefined ? {} : { maxTokens: before.maxTokens }),
    ...toolsOf(form, offer), ...(words === "" ? {} : { persona: words }), ...(form.effort === null ? {} : { effort: form.effort }),
    ...(form.helpers === null ? {} : { delegate: { enabled: true, maxDepth: 1, maxActiveChildren: form.helpers.atOnce, stopConditions: [`timeout-ms:${form.helpers.minutes * 60_000}`], ...(form.helpers.may === "read" ? { scope: ["READ_ONLY"] } : {}) } }) };
  // The same question that a chat asks at its start: does this AI take these values?
  const setup = chatSetup(preset);
  if (setup === null) throw refuse("SETUP_NOT_FOR_CHAT", "A chat cannot use this set-up. Choose another AI.");
  try { chatChoices(offer.chatAi({ provider: setup.provider, model: setup.model, tools: setup.tools }), settingsFrom({}), setup.settings); }
  catch (error) { throw error instanceof SettingsError ? refuse("SETUP_NOT_TAKEN", error.message, 409) : error; }
  return preset;
}

function step(workspace: string, seen: string, name: string, presets: readonly AgentPreset[], entry: AgentPreset | null): SetupStep {
  return { name, text: entry === null ? "" : YAML.stringify(entry), fingerprint: sha256Hex(canonicalize({ schema: "amc.setup-look/1", seen, presets })),
    sign: async (checkActor) => {
      const beforePublish = (): void => { checkActor(); assertOwnerMode(workspace, "agent add"); };
      try {
        beforePublish();
        (await preparePresetsAsync(workspace, presets, { beforePublish, assertInputsCurrent: () => { current(workspace, seen); } })).publish();
        const saved = readPresets(workspace), now = saved.ok ? saved.presets.find(({ id }) => id === name) : undefined;
        if (!saved.ok || (now === undefined ? entry !== null : entry === null || presetCompositionDigest(now) !== presetCompositionDigest(entry))) throw new Error("The saved list does not say what was signed.");
      } catch (error) {
        if (error instanceof StepRefusal) throw error;
        throw refuse("SETUPS_NOT_SAVED", "AMC could not sign the list of set-ups. Open the page again. If it happens again, type amc doctor in a terminal.", 409);
      }
    } };
}

export function planSetup(workspace: string, form: SetupForm, seen: string, offer: SetupOffer): SetupStep {
  const presets = current(workspace, seen), same = (id: string): boolean => id.toLowerCase() === form.name.toLowerCase();
  const before = form.replaces === null ? undefined : presets.find(({ id }) => id === form.replaces);
  if (form.replaces !== null && (before === undefined || chatSetup(before) === null)) throw changedMeanwhile("SETUPS_CHANGED");
  if (!NAME.test(form.name) && form.name !== form.replaces) throw refuse("SETUP_NAME", "Give it a name of up to 48 letters, numbers and spaces, for example Careful reader.");
  if (MANAGED_SETUP.test(form.name)) throw refuse("SETUP_NAME", "AMC uses names that begin with a4- or evolve- by itself. Take another name.");
  if (presets.some(({ id }) => id !== form.replaces && same(id))) throw refuse("SETUP_TAKEN", "There is a set-up with this name already. Change that one, or take another name.", 409);
  if (before === undefined && presets.length >= MOST) throw refuse("SETUPS_FULL", `This list holds ${MOST} set-ups at most. Remove one first.`, 409);
  const preset = presetOf(form, before, offer);
  return step(workspace, seen, preset.id, before === undefined ? [...presets, preset] : presets.map(one => one === before ? preset : one), preset);
}

/** Chats that began with it keep their record, and cannot go on without it. */
export function planSetupRemoval(workspace: string, name: string, seen: string): SetupStep {
  const presets = current(workspace, seen), before = presets.find(({ id }) => id === name);
  if (before === undefined || MANAGED_SETUP.test(name)) throw changedMeanwhile("SETUPS_CHANGED");
  return step(workspace, seen, name, presets.filter(one => one !== before), null);
}
