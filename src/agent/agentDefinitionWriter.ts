/**
 * The kinds of helper of one folder, for the person who owns it: AMC's page lists them, saves one, and switches one off
 * (src/api/helperKindsRouter.ts). A kind is a file `.amc/agents/<name>.md` that a person can also write by hand. The rules
 * for it stand in agentDefinitions.ts, and nothing is saved that they do not accept.
 *
 * Switching off renames the file to `<name>.md.off`, so nothing is deleted. Every change names the fingerprint that the
 * person saw, so two windows cannot overwrite each other.
 */
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { containedExists, listContainedDir, readContainedOrNull, renameContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { agentDefinitionFrom, MAX_AGENT_DEFINITION_STEPS, MAX_BODY_BYTES, MAX_DESCRIPTION_CHARS, type AgentDefinition } from "./agentDefinitions.js";
import { MAX_SUBAGENT_TIMEOUT_MS } from "./subagentStopConditions.js";

const FOLDER = ".amc/agents", MOST = 200, FILE_BYTES = 64 * 1024, MINUTE = 60_000;

/** What a person says about a kind of helper. `null`: no limit of its own. */
export interface HelperKindWords {
  readonly name: string;
  /** When to use it. The AI of the chat reads it to choose. */
  readonly description: string;
  readonly body: string;
  readonly tools: readonly string[] | null;
  readonly maxSteps: number | null;
  readonly minutes: number | null;
  readonly permissionMode: string | null;
  readonly skills: readonly string[] | null;
}
export interface HelperKind extends HelperKindWords {
  readonly on: boolean;
  readonly place: string;
  /** The fingerprint of the file. */
  readonly sha256: string;
  /** Why AMC does not use this file. Then the words are empty. */
  readonly problem: string | null;
}
/** One change, ready to run. The signed row about it is written first. */
export interface HelperKindStep { readonly name: string; readonly place: string; readonly sha256: string; readonly before: string | null; readonly run: () => HelperKind }

const placeOf = (name: string, on: boolean): string => `${FOLDER}/${name}.md${on ? "" : ".off"}`;
const refuse = (code: string, message: string): StepRefusal => new StepRefusal(code === "HELPER_TAKEN" ? 409 : 400, code, message);
const TAKEN = "There is a helper with this name already. Open it to change it.";
export const ONLY_LESS = "A kind of helper can only take rights away.";

interface Kept { readonly kind: HelperKind; readonly definition: AgentDefinition | null }

function read(workspace: string, name: string, on: boolean): Kept | null {
  const place = placeOf(name, on), empty = { name, description: "", body: "", tools: null, maxSteps: null, minutes: null, permissionMode: null, skills: null, on, place };
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(workspace, place, FILE_BYTES); }
  catch { return { definition: null, kind: { ...empty, sha256: "", problem: "AMC could not read this file. It may be a link, or too long." } }; }
  if (bytes === null) return null;
  const sha256 = sha256Hex(bytes), one = agentDefinitionFrom(name, place, bytes.toString("utf8"));
  if ("reason" in one) return { definition: null, kind: { ...empty, sha256, problem: one.reason } };
  return { definition: one, kind: { ...empty, sha256, description: one.description, body: one.body.trim(), tools: one.tools ?? null, maxSteps: one.maxSteps ?? null,
    minutes: one.timeoutMs === undefined ? null : one.timeoutMs / MINUTE, permissionMode: one.permissionMode ?? null, skills: one.skills ?? null, problem: null } };
}

/** The kinds of helper that stand in the folder itself, by name. */
export function listHelperKinds(workspace: string): HelperKind[] {
  const names = listContainedDir(workspace, FOLDER).flatMap(file => { const [, name, off] = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.md(\.off)?$/.exec(file) ?? []; return name === undefined ? [] : [{ name, on: off === undefined }]; });
  return names.sort((a, b) => a.name.localeCompare(b.name) || Number(b.on) - Number(a.on)).slice(0, MOST).flatMap(({ name, on }) => read(workspace, name, on)?.kind ?? []);
}

/** A person's own words, so that nothing in them becomes another line at the top of the file. */
const oneLine = (text: string): string => text.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();

/** What stands in the way in the words of the form. The rules of agentDefinitions.ts are asked once more afterwards. */
function assertWords({ name, description, body, tools, maxSteps, minutes, skills }: HelperKindWords): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw refuse("HELPER_NAME", "A name has small letters, numbers and dashes, 64 at most. It begins with a letter or a number.");
  if (description === "") throw refuse("HELPER_WORDS", "Say when to use this helper. The AI reads it to choose.");
  if (description.length > MAX_DESCRIPTION_CHARS) throw refuse("HELPER_WORDS", `"When to use it" is too long. ${MAX_DESCRIPTION_CHARS} letters are the most.`);
  if (body.trim() === "") throw refuse("HELPER_WORDS", "Write what this helper does.");
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw refuse("HELPER_WORDS", "This text is too long. 16 KB is the most.");
  if (tools?.length === 0) throw refuse("HELPER_TOOLS", "Choose at least one tool.");
  if (tools?.some(tool => tool === "delegate" || tool === "workflow")) throw refuse("HELPER_TOOLS", ONLY_LESS);
  if (maxSteps !== null && (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_AGENT_DEFINITION_STEPS)) throw refuse("HELPER_LIMITS", `A helper can have 1 to ${MAX_AGENT_DEFINITION_STEPS} steps.`);
  if (minutes !== null && !(Math.round(minutes * MINUTE) >= 1 && Math.round(minutes * MINUTE) <= MAX_SUBAGENT_TIMEOUT_MS)) throw refuse("HELPER_LIMITS", "AMC cannot use this number of minutes.");
  if (skills?.length === 0) throw refuse("HELPER_SKILLS", "Name a skill, or leave the field empty.");
}

/** What the form does not show stays as it was, so saving a hand-written file never takes a limit out of it. */
function textOf(words: HelperKindWords, before: AgentDefinition | null): string {
  const { name, description, body, tools, maxSteps, minutes, permissionMode, skills } = words;
  const top: readonly (readonly [string, string | number | undefined])[] = [["name", name], ["description", description], ["tools", tools?.join(", ")], ["scope", before?.scope?.join(", ")], ["maxSteps", maxSteps ?? undefined],
    ["timeoutMs", minutes === null ? undefined : Math.round(minutes * MINUTE)], ["model", before?.model], ["permissionMode", permissionMode ?? undefined], ["skills", skills?.join(", ")]];
  return `---\n${top.flatMap(([key, value]) => value === undefined ? [] : [`${key}: ${oneLine(String(value))}`]).join("\n")}\n---\n\n${body.trim()}\n`;
}

const seenAs = (kept: Kept | null, seen: string): Kept => {
  if (kept === null || kept.kind.sha256 !== seen) throw changedMeanwhile("HELPER_CHANGED");
  return kept;
};

/** `seen`: the fingerprint of the file that the person changed, or null for a new one. */
export function planHelperKind(workspace: string, input: HelperKindWords, seen: string | null): HelperKindStep {
  const words = { ...input, description: oneLine(input.description) };
  assertWords(words);
  const { name } = words, on = read(workspace, name, true), off = read(workspace, name, false);
  if (seen === null && (on ?? off) !== null) throw refuse("HELPER_TAKEN", TAKEN);
  if (seen === null && listContainedDir(workspace, FOLDER).length >= MOST) throw refuse("HELPER_LIMITS", `This folder has ${MOST} kinds of helper. That is the most.`);
  const before = seen === null ? null : seenAs(on ?? off, seen), isOn = before === null || on !== null, place = placeOf(name, isOn);
  const text = textOf(words, before?.definition ?? null), checked = agentDefinitionFrom(name, place, text);
  if ("reason" in checked) throw refuse("HELPER_WORDS", "AMC cannot use one of these values. Look at the tools, the asking mode and the skills.");
  return { name, place, sha256: sha256Hex(text), before: before?.kind.sha256 ?? null, run: () => {
    if (before !== null) seenAs(read(workspace, name, isOn), before.kind.sha256);
    try { writeContained(workspace, place, text, 0o600, before === null ? "create" : "replace"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw refuse("HELPER_TAKEN", TAKEN); throw error; }
    return read(workspace, name, isOn)!.kind;
  } };
}

/** Off: no new chat gets this kind. On again: as before. */
export function planHelperSwitch(workspace: string, name: string, on: boolean, seen: string): HelperKindStep {
  const kept = seenAs(read(workspace, name, !on), seen), place = placeOf(name, on);
  if (on && kept.kind.problem !== null) throw refuse("HELPER_WORDS", "AMC cannot use this file. Open it in an editor first.");
  const free = (): void => { if (containedExists(workspace, place)) throw refuse("HELPER_TAKEN", TAKEN); };
  free();
  return { name, place, sha256: kept.kind.sha256, before: kept.kind.sha256, run: () => {
    free();
    seenAs(read(workspace, name, !on), seen);
    renameContained(workspace, kept.kind.place, place);
    return read(workspace, name, on)!.kind;
  } };
}
