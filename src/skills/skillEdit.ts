import { basename, join, relative, sep } from "node:path";
import { keptSkillFile } from "../console/assets/keptSkill.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { houseChanged } from "../org/houseEvents.js";
import { describeUntrustedFindings } from "../shield/injection/untrustedTextScan.js";
import { StepRefusal } from "../studio/localOwner.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isReadyPlace } from "./readyTasks.js";
import { addressesIn, rememberAddresses } from "./skillAddresses.js";
import { renderSkillBody, SkillArgumentError } from "./skillArguments.js";
import { FRONTMATTER, judgeSkillFile, type Skill } from "./skillCatalog.js";
import { foundIn, lookUpSkills, sentence, type SkillEntry } from "./skillDesk.js";
import { scanSkill } from "./skillPrompt.js";
import { accept, keyLineIn, refuseBeforeDeciding, type SkillStep } from "./skillSteps.js";
import { isOwnPlace, isTaken, putSkill } from "./skillsRemoved.js";
import { skillFilesDigest, type SkillFolderFile } from "./skillTree.js";
import { realSkillPath } from "./skillTrustStore.js";

/**
 * A person changes the words of a skill on the page, or makes a copy of their own from one that belongs to somebody else
 * (docs/NATIVE_SKILLS.md). Only the description, the text and the blanks change. Every other line at the top and every
 * other file stay as they are. The version before is set aside and can come back.
 */
export interface SkillWords { readonly about: string; readonly text: string; readonly blanks: readonly string[] }
/** What the form starts from. `own`: it stands in AMC's own folder. */
interface EditStart extends SkillWords { readonly own: boolean; readonly otherFiles: number;
  /** Its text has a blank with a number, so `$5` is one too and gets no backslash. */
  readonly numbered: boolean }

const NOTHING = "Nothing was saved.";
const refuse = (status: 400 | 409, code: string, why: string): StepRefusal => new StepRefusal(status, code, `${why} ${NOTHING}`);
const mainFile = ({ skill, inspection }: SkillEntry): SkillFolderFile | undefined => inspection?.files.find(file => file.path === basename(skill!.sourcePath));
const bodyIn = (raw: string): string => FRONTMATTER.exec(raw)?.[2] ?? raw;
/** `$1` is a blank here. In a text without one, `$5` is an amount, and the file has a backslash before it. */
const hasNumberedBlank = (body: string): boolean => /(?<!\\)\$(?:ARGUMENTS\[)?\d{1,2}\b/.test(body);
const isOwn = (place: string): boolean => !isReadyPlace(place) && isOwnPlace(place);

/** Null when AMC cannot read it. The form waits until somebody accepted this version: a change would accept its other files along with it, unread. */
function editStart(entry: SkillEntry): EditStart | null {
  const main = mainFile(entry), { skill } = entry;
  if (skill === undefined || main === undefined) return null;
  const body = bodyIn(main.bytes.toString("utf8")).replace(/\r\n/g, "\n"), numbered = hasNumberedBlank(body);
  return { own: isOwn(entry.place), about: skill.description.replace(/\s+/g, " ").trim(), blanks: skill.argumentNames ?? [], otherFiles: entry.inspection!.files.length - 1, numbered,
    text: (numbered ? body : body.replace(/\\\$(?=\d{1,2}\b)/g, "$")).replace(/\n$/, "") };
}

/** One setting at the top with everything that belongs to it, as text: comments and lines that AMC does not know stay. */
const setting = (key: string): RegExp => new RegExp(`(?:^|\\r?\\n)(["']?)${key}\\1[ \\t]*:[^\\r\\n]*(?:\\r?\\n(?:[ \\t]+[^\\r\\n]*|-[ \\t][^\\r\\n]*|(?=\\r?\\n)))*`);
function withSetting(front: string, key: string, value: string | null): string {
  const line = value === null ? "" : `${key}: ${value}`, found = setting(key).exec(front);
  if (found === null) return [front, line].filter(Boolean).join("\n");
  return `${front.slice(0, found.index)}${line && found.index > 0 ? "\n" : ""}${line}${front.slice(found.index + found[0].length)}`.replace(/^\r?\n/, "");
}

function changedFile(raw: string, skill: Skill, name: string, { about, text, blanks }: SkillWords): Buffer {
  const old = FRONTMATTER.exec(raw)?.[1] ?? "", body = bodyIn(raw), before = skill.argumentNames ?? [];
  const same = blanks.length === before.length && blanks.every((blank, at) => blank === before[at]);
  const front = [
    ...(name === skill.name ? [] : [["name", name] as const]),
    // Without a line of its own, the description was the first line of the text, which may be another one now.
    ...(about === skill.description && setting("description").test(old) ? [] : [["description", JSON.stringify(about)] as const]),
    ...(same ? [] : [["arguments", blanks.length === 0 ? null : JSON.stringify(blanks)] as const, ["argument-hint", blanks.length === 0 ? null : JSON.stringify(blanks.map(blank => `[${blank}]`).join(" "))] as const])
  ].reduce((now, [key, value]) => withSetting(now, key, value), old);
  const words = hasNumberedBlank(body) ? text : text.replace(/\$(?=\d{1,2}\b)/g, "\\$");
  return Buffer.from(`${front === "" ? "" : `---\n${front}\n---\n`}${words}\n`);
}

/** The lines that the form does not show, as AMC reads them: they have to come out as they went in. */
function restOf({ name: _name, description: _about, body: _body, digest: _digest, sourcePath: _path, kind: _kind, argumentNames: _blanks, argumentHint: _hint, directory: _folder, ...rest }: Skill): string {
  return canonicalize(rest);
}

/** What stands in the way of these words, or the file they make. `from` is the skill they change. */
function judged(name: string, words: SkillWords, from?: { readonly raw: string; readonly skill: Skill; readonly kind: Skill["kind"] }): { readonly skill: Skill; readonly file: Buffer } {
  const { about, text, blanks } = words;
  if (!text.trim()) throw refuse(400, "SKILL_UNREADABLE", "Write the steps the skill should follow.");
  if (!about.trim() || about !== about.trim() || /[\r\n\u0085\u2028\u2029]/u.test(about)) throw refuse(400, "SKILL_UNREADABLE", "Its description must be one line of text.");
  const file = from === undefined ? Buffer.from(keptSkillFile({ name, about, text, blanks: [...blanks] })) : changedFile(from.raw, from.skill, name, words);
  const skill = judgeSkillFile(name, from?.kind ?? "skill", join(resolveAmcHome(), "skills", name, "SKILL.md"), file);
  if ("reason" in skill) throw refuse(400, "SKILL_UNREADABLE", sentence(skill.reason));
  if (skill.description !== about) throw refuse(400, "SKILL_UNREADABLE", "Its description must be one line of text.");
  const was = from && judgeSkillFile(from.skill.name, from.skill.kind, from.skill.sourcePath, Buffer.from(from.raw));
  if (was !== undefined && ("reason" in was || restOf(skill) !== restOf(was) || (skill.argumentNames ?? []).join() !== blanks.join())) {
    throw refuse(409, "SKILL_UNREADABLE", "AMC cannot change the lines at the top of this skill without losing one. Change its file yourself.");
  }
  const flagged = scanSkill(skill, skill.body), key = keyLineIn(text);
  if (flagged !== null) throw refuse(409, "SKILL_FLAGGED", `AMC's scan found ${foundIn(describeUntrustedFindings(flagged.findings))}, so no chat would use it. Change it, then save it again.`);
  if (key !== null || keyLineIn(about) !== null) {
    throw refuse(409, "SKILL_HOLDS_KEY", `It holds what looks like a key or a password (${key === null ? "in the description" : `line ${key}`}). An AI company would get it with every chat that uses this skill. Take it out, then save it again.`);
  }
  return { skill, file };
}

const entryAt = (workspace: string, name: string, digest: string): SkillEntry => {
  const entry = lookUpSkills(workspace, name).entries.find(one => one.card.name === name && one.card.digest === digest && one.removed === undefined);
  if (entry === undefined) throw new StepRefusal(409, "SKILL_CHANGED", "Its files changed. Open it again. Your words are still here.");
  return entry;
};

interface SkillCheck { readonly file: string | null; readonly problem: string | null; readonly preview: string | null }
/** While somebody writes: the file that would be saved, what stands in its way, and the text with the blanks filled. Saves nothing. */
export function checkSkillWords(workspace: string, name: string, words: SkillWords, typed: string, from?: { readonly name: string; readonly digest: string }): SkillCheck {
  const entry = from === undefined ? undefined : entryAt(workspace, from.name, from.digest), raw = entry && mainFile(entry)?.bytes.toString("utf8");
  try {
    const { skill, file } = judged(name, words, entry?.skill === undefined || raw === undefined ? undefined : { raw, skill: entry.skill, kind: isOwn(entry.place) && from?.name === name ? entry.skill.kind : "skill" });
    const text = file.toString("utf8");
    try { return { file: text, problem: null, preview: renderSkillBody(skill.body, { rest: typed, file: skill, argumentNames: skill.argumentNames ?? [], workspace }).text }; }
    catch (error) { if (error instanceof SkillArgumentError) return { file: text, problem: "These are too many words after the name.", preview: null }; throw error; }
  } catch (error) {
    if (error instanceof StepRefusal) return { file: null, problem: error.message.replace(` ${NOTHING}`, ""), preview: null };
    throw error;
  }
}

/** Saves the changed words in place, or as a skill of its own when `as` gives a new name. */
export function planChangedSkill(workspace: string, name: string, { digest: before, as, ...words }: SkillWords & { readonly digest: string; readonly as?: string }): SkillStep {
  refuseBeforeDeciding(workspace, NOTHING);
  const entry = entryAt(workspace, name, before), { skill, inspection, place, card } = entry, main = mainFile(entry), copy = as !== undefined;
  if (!copy && !isOwn(place)) {
    const whose = isReadyPlace(place) ? "It comes with AMC" : /[\\/]\.claude[\\/]/.test(place) ? "It belongs to Claude Code. AMC does not change it there" : "It does not stand in AMC's own folder";
    throw refuse(409, "SKILL_BELONGS_ELSEWHERE", `${whose}. Make your own copy.`);
  }
  if (skill === undefined || inspection === undefined || main === undefined || card.state !== "ready") throw refuse(409, "SKILL_NOT_ACCEPTED", "Read and accept this version first. Then you can change it.");
  if (managedExtensionRefusal(loadManagedState(), "unreviewedSkills") !== null) throw refuse(409, "SKILL_NEEDS_SIGNATURE", "The rules of this organisation let AMC use signed skills only, so it could not use your words.");
  const named = as ?? name, command = !copy && skill.kind === "command", home = realSkillPath(resolveAmcHome());
  if (copy && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(named)) throw refuse(400, "SKILL_UNREADABLE", "A name can have up to 64 letters, digits, - and _, and no spaces. For example: weekly-letter.");
  const target = copy ? join(home, "skills", named) : place, rel = relative(home, target).split(sep).join("/");
  if (copy && (isTaken(target) || lookUpSkills(workspace, named).entries.some(one => one.removed === undefined && one.card.name.toLowerCase() === named.toLowerCase()))) {
    throw refuse(409, "SKILL_NAME_TAKEN", "There is already a skill with this name. Choose another name.");
  }
  const { file } = judged(named, words, { raw: main.bytes.toString("utf8"), skill, kind: command ? "command" : "skill" });
  const files = command ? [{ path: "", bytes: file }] : inspection.files.map(one => one === main ? { ...one, path: "SKILL.md", bytes: file } : one);
  const digest = command ? sha256Hex(file) : skillFilesDigest(files, true);
  if (!copy && digest === before) throw refuse(409, "SKILL_SAME", "You changed nothing.");
  const texts = files.map(one => one.bytes.toString("utf8"));
  return { digest, places: [target], ...(copy ? { copyOf: before } : { before }), run: by => {
    if (!copy) entryAt(workspace, name, before);
    // Accepted first, so no chat ever finds it there without that.
    accept(named, target, digest, rememberAddresses(addressesIn(texts)), workspace, by);
    putSkill(rel, files, copy ? undefined : skill);
    houseChanged(resolveAmcHome(), "SKILLS_CHANGED");
    const kept = lookUpSkills(workspace, named).entries.find(one => one.place === target && one.card.digest === digest);
    if (kept === undefined) throw new StepRefusal(409, "SKILL_CHANGED", "Its files changed while AMC saved it. Open the list again and look at its state.");
    return kept.card;
  } };
}

/** What AMC does with each line at the top of a skill. */
const FOLLOWS: ReadonlySet<string> = new Set(["name", "description", "disable-model-invocation", "user-invocable", "argument-hint", "arguments", "disallowed-tools", "paths"]);
const SHOWS: ReadonlySet<string> = new Set(["allowed-tools", "model", "effort", "when_to_use"]), NOT_HERE: ReadonlySet<string> = new Set(["context", "agent", "hooks"]);
interface TopLine { readonly name: string; readonly value: string; readonly does: "follows" | "shows" | "not" | "unknown" }
export function topLines(raw: string): readonly TopLine[] {
  const front = FRONTMATTER.exec(raw)?.[1] ?? "";
  return front.split(/\r?\n(?=["']?[A-Za-z][\w-]*["']?[ \t]*:)/).flatMap((part): TopLine[] => {
    const [, name, value] = /^["']?([A-Za-z][\w-]*)["']?[ \t]*:([\s\S]*)$/.exec(part) ?? [];
    return name === undefined ? [] : [{ name, value: value!.replace(/[\s\u0000-\u001f\u007f-\u009f\p{Cf}]+/gu, " ").trim().slice(0, 200), does: FOLLOWS.has(name) ? "follows" : SHOWS.has(name) ? "shows" : NOT_HERE.has(name) ? "not" : "unknown" }];
  });
}

/** For the page of one skill: what its form starts from, and the lines at the top. */
export function showForEdit(workspace: string, name: string, digest: string | null): { readonly edit: EditStart | null; readonly top: readonly TopLine[] } {
  const entry = lookUpSkills(workspace, name).entries.find(one => one.card.name === name && one.card.digest === digest), main = entry?.skill && mainFile(entry);
  return main === undefined ? { edit: null, top: [] } : { edit: editStart(entry!), top: topLines(main.bytes.toString("utf8")) };
}
