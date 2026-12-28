import { hooksComponent } from "../harness/harnessWorkspace.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { StepRefusal } from "../studio/localOwner.js";
import { unifiedDiff } from "../tools/builtin/lineDiff.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { hookMisses, hookSentence, programOf, type HookMisses } from "./hookWords.js";
import { readHookTexts, toShow, visible, type HookText, type Shown } from "./hookTexts.js";
import { organisationHookSetup } from "./managedRequiredHooks.js";
import { isPersonHooks, loadPersonHooks, personHooksLeftOut, personHooksOffHere, personHooksRoot, startForAllFolders } from "./personHooks.js";
import { hooksTrustedBefore, loadNativeCommandHooks, NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOKS_REL, type NativeCommandHookHandler, type NativeCommandHookLoad, type ParsedHooks } from "./nativeCommandHookConfig.js";
import { HOOKS_COUNT } from "./whenItCounts.js";

/**
 * The hooks of this folder for the person who owns it (docs/NATIVE_HOOKS.md): every hook as a sentence, the programs behind
 * them, whether they run and why not, and what is different since somebody trusted them. What runs is decided in
 * nativeCommandHookGate.ts and nativeCommandHookConfig.ts and nowhere else; this file reads that and says it in words.
 */
export type HooksState =
  | "none" | "works"
  /** Trusted, and every one is switched off. */
  | "off"
  /** They stand still, and nothing is refused because of them. */
  | "folder-not-trusted" | "turned-off"
  /** AMC refuses every action of an AI in this folder until somebody acts. */
  | "waiting" | "changed" | "invalid" | "gone";
interface HookCard {
  /** The event and its number there, as in `PreToolUse:1`. */
  readonly id: string;
  readonly sentence: string;
  readonly mayRefuse: boolean;
  /** The names it listens to that no tool here has. */
  readonly misses: HookMisses | null;
  /** Why AMC does not start it in this folder, for a hook that the person keeps for all folders. Else null. */
  readonly stopped: string | null;
  readonly off: boolean;
  readonly program: string;
  /** Its file in the folder, or null for a program that stands somewhere else. */
  readonly file: string | null;
  readonly command: readonly string[];
  readonly matcher: string;
  readonly seconds: number;
  /** What a person wrote beside it: why it is there, where it comes from, when it can go. */
  readonly notes: readonly { readonly name: string; readonly text: string }[];
}
interface OrganisationCards { readonly label: string; readonly why: string; readonly works: boolean; readonly hooks: readonly HookCard[] }
interface HookChanges {
  /** Did AMC keep the texts of last time? If not, it names the files only. */
  readonly kept: boolean;
  readonly files: readonly { readonly path: string; readonly diff: string | null }[];
}
export interface HooksList {
  readonly state: HooksState;
  readonly why: string;
  readonly path: string;
  /** The fingerprint of exactly this version, with every file beside it. Null when there is nothing that can be trusted. */
  readonly mark: string | null;
  /** Did somebody trust hooks of this folder on this computer, this version or another one? */
  readonly trustedBefore: boolean;
  readonly hooks: readonly HookCard[];
  /** All of them are off by one word at the top of the file, whatever stands at each. */
  readonly allOff: boolean;
  readonly files: readonly Shown<HookText>[];
  readonly changed: HookChanges | null;
  readonly organisation: OrganisationCards | null;
  /** When a change of them counts. */
  readonly counts: string;
}

const REFUSES = "Until somebody does, AMC refuses every action of an AI in this folder.";
const WHY: Readonly<Record<Exclude<HooksState, "invalid">, string>> = {
  none: "A hook is a small program of yours. AMC runs it at a fixed moment, such as before the AI writes a file, and it may refuse.",
  works: "These hooks run in every chat that uses this folder. A change to any of their files stops them until somebody looks again.",
  off: "Every hook of this folder is switched off, so AMC runs none of them. You still trust them.",
  "folder-not-trusted": "Nobody has trusted this folder on this computer, so its hooks do not run. In a terminal: amc trust workspace",
  "turned-off": "Your organisation switched the hooks of folders off, so these do not run.",
  waiting: `Nobody has looked at these hooks on this computer yet. Read the programs, then trust them. ${REFUSES}`,
  changed: `Something is different since somebody trusted these hooks. Look at it again. ${REFUSES}`,
  gone: "Somebody trusted hooks here, and their file is gone. AMC refuses every action of an AI in this folder until the file is back, or until somebody stops trusting it."
};

const EVERYWHERE = "Until somebody does, AMC refuses every action of an AI in every folder where they are on.";
/** The same for the hooks that a person keeps for all folders (personHooks.ts). */
const WHY_MINE: Readonly<Record<Exclude<HooksState, "invalid">, string>> = {
  none: "", works: "These run in every folder on this computer where they are on.", off: "Every one of them is switched off, so AMC runs none of them. You still trust them.",
  "folder-not-trusted": "", "turned-off": "Your organisation switched hooks of people off, so these do not run.",
  waiting: `Nobody has looked at these hooks on this computer yet. Read the programs, then trust them. ${EVERYWHERE}`,
  changed: `Something is different since you trusted these hooks. Look at them again. ${EVERYWHERE}`,
  gone: "You trusted hooks for all folders, and their file is gone. AMC refuses every action of an AI in the folders where they are on, until the file is back or until you stop trusting it."
};

/** In place of `WHY_MINE.works`, when AMC does not start one of them in this folder. */
const ONE_STOPPED = "At least one of these hooks does not start in this folder. Its card says why.";

/** `here`: the folder where a hook of the person for all folders has to start. */
const hookCard = (handler: NativeCommandHookHandler, off = false, here?: string): HookCard => {
  const start = here === undefined || off ? null : startForAllFolders(here, handler.argv[0]!);
  return { id: `${handler.event}:${handler.index}`, sentence: hookSentence(handler), misses: hookMisses(handler), stopped: typeof start === "string" ? start : null, off, mayRefuse: NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(handler.event),
    program: programOf(handler), file: handler.argv[1] ?? null, command: handler.argv.map(cleanLabel), matcher: handler.matcher === "" ? "*" : handler.matcher, seconds: handler.timeoutMs / 1000,
    notes: Object.entries(handler.controlNote ?? {}).flatMap(([name, text]) => text === undefined ? [] : [{ name, text: cleanLabel(text) }]) };
};
/** In the order of the file, with the ones that are switched off in their places. */
const cardsOf = ({ handlers, off = [] }: ParsedHooks, here?: string): readonly HookCard[] => [...handlers.map(one => ({ one, paused: false })), ...off.map(one => ({ one, paused: true }))]
  .sort((a, b) => NATIVE_COMMAND_HOOK_EVENTS.indexOf(a.one.event) - NATIVE_COMMAND_HOOK_EVENTS.indexOf(b.one.event) || a.one.index - b.one.index).map(({ one, paused }) => hookCard(one, paused, here));

function organisationCards(): OrganisationCards | null {
  const setup = organisationHookSetup();
  if (setup === null) return null;
  const { load, organisation } = setup, stopped = organisation.recheck();
  return { label: cleanLabel(organisation.label), works: stopped === undefined, hooks: load.status === "trusted" ? load.handlers.map(one => hookCard(one)) : [],
    why: stopped === undefined ? "Only your organisation can change these." : `AMC refuses what these hooks guard, because they cannot run: ${cleanLabel(stopped)}` };
}

/** Which of the reasons counts. The folder and the organisation come first, as when a chat starts. */
function stateOf(workspace: string, load: NativeCommandHookLoad, trustedBefore: boolean): HooksState {
  if (load.status === "absent" && load.paused === undefined) return "none";
  // The person's own ones need no trust in a folder.
  const { status } = isPersonHooks(workspace) ? { status: managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks") === null ? load.status : "turned-off-by-floor" }
    : hooksComponent(workspace, admitFolderContent(workspace).loaded, loadManagedState());
  if (status === "folder-not-trusted") return "folder-not-trusted";
  if (status === "turned-off-by-floor") return "turned-off";
  if (load.status === "absent") return "off";
  if (load.status === "trusted") return "works";
  if (load.status === "invalid") return load.missing === true ? "gone" : "invalid";
  return trustedBefore ? "changed" : "waiting";
}

function changesOf(files: readonly HookText[], before: NonNullable<ReturnType<typeof hooksTrustedBefore>>): HookChanges {
  const { texts, changed } = before;
  if (texts === null) return { kept: false, files: changed.map(path => ({ path, diff: null })) };
  return { kept: true, files: changed.map(path => {
    const was = texts.get(path), one = files.find(file => file.path === path), is = one === undefined ? "" : one.text;
    // A file that is new has no text from before, and one whose text AMC did not keep has none either: only the first is a difference.
    if (is === null || (was === undefined && before.had.has(path))) return { path, diff: null };
    return { path, diff: unifiedDiff(path, visible(was ?? "").text, visible(is).text).text };
  }) };
}

/** The hooks of the person for all folders, and how they stand in this one. */
export interface MyHooks extends Omit<HooksList, "organisation"> {
  /** Do they run in this folder? */
  readonly here: boolean;
  /** Why none of them can run in this folder, whatever the person wants. */
  readonly leftOut: string | null;
}
export function readHooksHere(workspace: string): HooksList & { readonly mine: MyHooks } {
  const { status } = loadPersonHooks(workspace), { organisation: _organisation, ...mine } = readHooks(personHooksRoot(), status === "trusted" ? workspace : undefined);
  return { ...readHooks(workspace), mine: { ...mine, here: !personHooksOffHere(workspace) && status !== "absent", leftOut: personHooksLeftOut(workspace) } };
}

/** `here`: for the hooks of the person, the folder where they run now. Each card then says when AMC does not start its hook there. */
export function readHooks(workspace: string, here?: string): HooksList {
  const load = loadNativeCommandHooks(workspace), before = hooksTrustedBefore(workspace, load), state = stateOf(workspace, load, before !== null);
  const parsed = load.status === "trusted" || load.status === "untrusted" ? load : load.status === "absent" ? load.paused ?? null : null;
  const files = parsed === null ? [] : readHookTexts(workspace, [{ rel: NATIVE_COMMAND_HOOKS_REL, sha256: parsed.sha256 }, ...parsed.references]);
  if (files === null) throw new StepRefusal(409, "HOOKS_CHANGED", "The file changed. Look at it again.");
  const hooks = parsed === null ? [] : cardsOf(parsed, here);
  return { state, path: load.path, mark: parsed?.mark ?? null, trustedBefore: before !== null, hooks, allOff: parsed?.allOff === true, files: files.map(toShow),
    why: state === "invalid" ? `AMC cannot use the file, so it refuses every action of an AI ${isPersonHooks(workspace) ? "in every folder where they are on" : "in this folder"}. The mistake: ${load.status === "invalid" ? cleanLabel(load.reason) : ""}` : hooks.some(one => one.stopped !== null) ? ONE_STOPPED : (isPersonHooks(workspace) ? WHY_MINE : WHY)[state],
    changed: state === "changed" && before !== null ? changesOf(files, before) : null, organisation: organisationCards(), counts: HOOKS_COUNT };
}
