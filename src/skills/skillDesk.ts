import { existsSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { toolsClosedWith } from "../agent/nativeToolCapabilities.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { SKILLS_COUNT } from "../extensions/whenItCounts.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { describeUntrustedFindings } from "../shield/injection/untrustedTextScan.js";
import { changedMeanwhile } from "../studio/localOwner.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { addressesIn, describeAddresses, rememberAddresses, type SkillAddresses } from "./skillAddresses.js";
import { commandFolderIn, finishCatalog, skillReader, SKILL_CATALOG_LIMITS, type Skill } from "./skillCatalog.js";
import { readSkillDeciders, type SkillDecider } from "./skillDeciders.js";
import { strangeToolWords } from "./claudeToolNames.js";
import { isReadyPlace } from "./readyTasks.js";
import { toldAndLeftOut } from "./skillLoadTool.js";
import { scanSkill } from "./skillPrompt.js";
import { readSkillSwitches, SKILL_SWITCHES_REL, type OnlyWhenAsked } from "./skillSwitches.js";
import { skillToolState, type SkillToolState } from "./skillToolGrant.js";
import { governedSkillSteps, placeOfSkill, sharedAgentsFolder, type GovernedSkill, type HeldSkill, type SkillInspection, type SkillReading } from "./skillTiers.js";
import { placeBefore, removedSkills, type RemovedSkill } from "./skillsRemoved.js";
import { skillTreeDigest, TREE_CHANGED, type SkillFolderFile } from "./skillTree.js";
import { scanSkillFile, scanSkillFiles, type SkillTreeScan } from "./skillTreeScan.js";
import { readSkillTrust, realSkillPath, reviewKey, type SkillReview } from "./skillTrustStore.js";
import { workspaceSkillRoots } from "./skillTurn.js";

/**
 * The skills of this computer for the person who owns it: AMC's page lists them, shows one, and takes a decision about it
 * (src/api/skillsRouter.ts). What may load is decided in skillTiers.ts and nowhere else. This file reads that decision and
 * says it in words a person can act on, and never says that a skill works when a chat would refuse it.
 */
type SkillState = "ready" | "waiting" | "changed" | "refused";
export interface SkillCard {
  readonly name: string;
  /** The skill's own description, on one line without hidden characters. */
  readonly about: string;
  readonly from: string;
  readonly state: SkillState;
  readonly why: string;
  /** What a person types to use it. Null when it is not ready, or when only the AI can start it. */
  readonly start: string | null;
  /** What its file says about the words that belong after the name, such as "[customer] [date]". */
  readonly hint: string | null;
  readonly files: number;
  /** Of exactly this version, with all its files. Null when AMC cannot read it whole; then nobody can decide about it. */
  readonly digest: string | null;
  /** Who accepted exactly this version, and when. The id of the account is there for a decision on the page only. */
  readonly acceptedBy: string | null;
  readonly acceptedUser: string | null;
  readonly acceptedAt: string | null;
  /** What keeps an AI from starting it by itself: its own file, the switch for all skills, or the one for this skill. */
  readonly onlyWhenAsked: OnlyWhenAsked | null;
  /** It waits, AMC read it whole, found nothing and can show every file of it: an owner may accept it together with others. */
  readonly fitsTheList: boolean;
  /** This version was accepted that way. */
  readonly fromList: boolean;
}
/** Whether an AI starts skills by itself here. */
interface SkillsByItself {
  /** Is the tool for it in the signed list of tools? "unverified": AMC cannot rely on that list. */
  readonly tool: SkillToolState;
  /** The switch for all skills: an AI starts one only when a person types its name. */
  readonly onlyWhenAsked: boolean;
  /** How many skills the AI is told about at the start of a chat, and which ones are left out for want of room. */
  readonly told: number;
  readonly leftOut: readonly string[];
}
interface SkillList {
  readonly skills: readonly SkillCard[];
  readonly byItself: SkillsByItself;
  /** What kept AMC from reading a whole folder. */
  readonly notes: readonly string[];
  /** When a change of them counts. */
  readonly counts: string;
}

/** One file of a skill as the person reads it. `found` is what the scan found in it, by line; empty when nothing. */
interface SkillPaperFile { readonly path: string; readonly bytes: number; readonly kind: "text" | "binary" | "oversize"; readonly found: string; readonly text: string | null }
/** The limits in the skill's own fields that AMC applies. All empty when it has none, whatever its text says. */
interface SkillLimits {
  /** Tools that close when it starts, whoever starts it, for the rest of the chat. */
  readonly closedTools: readonly string[];
  /** The AI may start it by itself only after it opened a file whose path matches one of these. */
  readonly onlyAfterFiles: readonly string[];
  /** The AI may not start it by itself. */
  readonly onlyWhenYouAsk: boolean;
  /** A person cannot start it with `/name`. */
  readonly notInTheMenu: boolean;
}
interface SkillPaper {
  readonly skill: SkillCard;
  /** Its folder, or its file, on this computer. */
  readonly place: string;
  /** The file with its instructions, exactly as it is: the first of `files`. Null when AMC cannot read the skill whole. */
  readonly text: string | null;
  readonly found: string;
  readonly limits: SkillLimits;
  /** The addresses AMC sees in the texts of `files`. Null when AMC cannot read the skill whole. */
  readonly addresses: SkillAddresses | null;
  /** Every file the digest covers. */
  readonly files: readonly SkillPaperFile[];
}

/** One skill at one place. */
export interface SkillEntry {
  readonly card: SkillCard;
  /** Its folder or file. For a removed one, the place it had. */
  readonly place: string;
  /** What a person last said about exactly this version at this place. */
  readonly decided: SkillReview["decision"] | null;
  readonly skill?: Skill;
  readonly removed?: RemovedSkill;
  readonly inspection?: SkillInspection;
}

/**
 * The reasons of AMC's own parts in the words of a card. The first one that fits counts. The parts keep their wording:
 * reports print it, and it is in the digest of a catalog. A reason that is not here is plain already.
 */
function plainWords(): readonly (readonly [RegExp, string])[] {
  const { fileBytes, totalBytes, entries, roots } = SKILL_CATALOG_LIMITS, signs = "letters, digits, - and _";
  return [
    [/^no --- frontmatter block.*$/, "at the very top of its text, AMC finds no lines between two --- that say its name and what it is for"],
    [/^frontmatter is not valid YAML: Map keys must be unique.*$/, "between the two --- at the top of its text, one setting stands twice"],
    [/^frontmatter (?:is not valid YAML|must be a YAML mapping).*$/, "AMC cannot read what stands between the two --- at the top of its text"],
    [/^frontmatter name (".*") does not match its directory (".*")$/, "its text calls it $1, but its folder is called $2"],
    [/^frontmatter name (".*") does not match its file (".*")$/, "its text calls it $1, but its file is called $2"],
    [/^skill name must be .*$/, `AMC cannot use the name of its folder. A name has up to 128 ${signs}, begins with a letter or a digit, and has no spaces`],
    [/^command name must be .*$/, `AMC cannot use its name. A command has one name or two, as in undo or git:undo, each with up to 64 ${signs} and no spaces`],
    [/^command name collides .*$/, "a skill and a command there have the same name, so AMC uses neither"],
    [/^skill exceeds .*$/, `it is larger than AMC takes: ${fileBytes / 1024} KiB for one text, ${totalBytes / 1024 / 1024} MiB for all together`],
    [/^skill source changed .*$/, "something changed there while AMC read it. Open the list again"],
    [/^skill source could not be .*$/, "AMC could not read it as a text"],
    [/^the skill review store is unreadable.*$/, "AMC cannot read which skills were accepted, so it uses none of them. Move <AMC home>/state/skill-trust.json aside, then accept them again"],
    [/^symbolic-link skill source refused$/, "it is a link, and AMC does not follow links"],
    // What stands behind "AMC could not read <folder>:".
    [/^symbolic-link root$/, "a link leads there, and AMC does not follow links"],
    [/^symbolic-link command entry$/, "it holds a link, and AMC does not follow links"],
    [/^root is not a directory$/, "it is not a folder"],
    [/^root could not be .*$/, "this computer did not let AMC open it"],
    [/^entry limit$/, `AMC looks at ${entries.toLocaleString("en-US")} files and folders in all, and there are more`],
    [/^Skill roots exceed .*$/, `AMC looks into ${roots} folders with skills, and there are more`],
    [/^Additional discovery problems .*$/, "more things there cannot be used than AMC lists"],
    // A setting at the top of a text, by its name.
    [/^[a-z_-]+ (?:must|exceeds|lists|contains) .*$/, "its setting $&"]
  ];
}
function inPlainWords(reason: string): string {
  const alone = reason.replace(/^it could not be read: /, ""), known = plainWords().find(([pattern]) => pattern.test(alone));
  return known === undefined ? alone : alone.replace(...known);
}
/** A reason as a sentence on a card. */
export function sentence(reason: string): string {
  const said = inPlainWords(reason);
  return said.charAt(0).toUpperCase() + said.slice(1) + (/[.!?]$/.test(said) ? "" : ".");
}
const oneLine = (text: string): string => text.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

/** What the scan found, without the names of its rules, which say nothing to a person. */
export const foundIn = (findings: string): string => findings.replace(/ \[[^\]]*\]/g, "");

/** What a folder in the path of a copied skill says about the program it was copied from. */
const PROGRAMS: Readonly<Record<string, string>> = { ".claude": "Claude Code", ".pi": "pi", ".codex": "Codex", ".cursor": "Cursor", ".gemini": "Gemini CLI", ".agents": "the shared folder ~/.agents" };
const programOf = (path: string): string => path.split(/[\\/]/).map(part => Object.hasOwn(PROGRAMS, part) ? PROGRAMS[part] : undefined).find(one => one !== undefined) ?? "another folder";

/** What this computer remembers about its skills, read once for a list. */
class Memory {
  readonly home = realSkillPath(resolveAmcHome());
  private readonly trust = readSkillTrust();
  private readonly deciders = readSkillDeciders();

  private readonly reviews = new Map<string, [string, SkillReview][]>();

  constructor() {
    if (this.trust === "corrupt") return;
    for (const entry of Object.entries(this.trust.reviews)) {
      const place = entry[1].sourcePath;
      const group = this.reviews.get(place);
      if (group) group.push(entry);
      else this.reviews.set(place, [entry]);
    }
  }

  private reviewsAt(place: string): [string, SkillReview][] { return this.reviews.get(place) ?? []; }
  private decider(key: string): SkillDecider | undefined { return this.deciders === "corrupt" ? undefined : this.deciders[key]; }

  acceptedBefore(place: string): boolean { return this.reviewsAt(place).some(([, review]) => review.decision === "accepted"); }

  review(place: string, digest: string | null): SkillReview | undefined {
    return digest === null || this.trust === "corrupt" ? undefined : this.trust.reviews[reviewKey(place, digest)];
  }

  accepted(place: string, digest: string | null): Pick<SkillCard, "acceptedBy" | "acceptedUser" | "acceptedAt" | "fromList"> {
    const review = this.review(place, digest);
    if (review?.decision !== "accepted") return { acceptedBy: null, acceptedUser: null, acceptedAt: null, fromList: false };
    const note = this.decider(reviewKey(place, review.treeSha256)), who = note?.at === review.at ? note : undefined;
    return { fromList: who?.fromList === true, acceptedAt: review.at, acceptedUser: who?.user ?? null, acceptedBy: this.deciders === "corrupt" ? "a person" : who?.name ?? "a person in the terminal" };
  }

  /** What is known of the addresses in the version that a person accepted last at this place, when it is another one than this. */
  addressesBefore(place: string, digest: string): readonly string[] | "none" | "unknown" {
    if (this.trust === "corrupt") return "unknown";
    const [last] = this.reviewsAt(place).filter(([, review]) => review.decision === "accepted").sort(([, a], [, b]) => b.at.localeCompare(a.at));
    if (last === undefined || last[1].treeSha256 === digest) return "none";
    return this.decider(last[0])?.addresses ?? "unknown";
  }

  from(name: string, place: string, digest: string | null, scope: GovernedSkill["governance"]["scope"]): string {
    const mark = this.trust === "corrupt" ? undefined : this.trust.marks[place];
    if (isReadyPlace(place)) return "AMC";
    if (digest !== null && this.decider(reviewKey(place, digest))?.fromChat) return "Kept from a chat";
    if (mark?.origin === "imported" && mark.from?.startsWith("https://")) return `Brought from ${mark.from.slice(8)}`;
    if (mark?.origin === "imported") return `Brought from ${programOf(mark.from ?? "")}`;
    // A running chat marks every skill that is new or different since it began, whoever wrote it.
    if (mark?.origin === "agent-authored") return "Appeared or changed during a chat";
    if (this.reviewsAt(place).some(([key]) => this.decider(key)?.fromChat)) return "Kept from a chat";
    switch (scope) {
      case "plugin": return `The plugin ${name.split(":")[0]}`;
      case "agents-home": return "The shared folder ~/.agents";
      case "claude-home": return "Claude Code's folder";
      case "pi-home": return "pi's folder";
      case "amc-dot-home": return "Your folder ~/.amc";
      case "claude-project": return "This project, its .claude folder";
      case "pi-project": return "This project, its .pi folder";
      default: return place.startsWith(this.home + sep) ? "AMC's own folder" : "This project";
    }
  }
}

const TERMINAL_ONLY = "AMC's scan found something in its text, so no chat in the browser uses it, accepted or not. A person can still use it in the terminal.";

/** Why a skill that loads is ready, or why a chat in the browser still refuses it. */
function whenLoaded(skill: GovernedSkill, flagged: boolean): Pick<SkillCard, "state" | "why"> {
  if (flagged) return { state: "refused", why: TERMINAL_ONLY };
  const { tier } = skill.governance;
  return { state: "ready", why: [
    tier === "builtin" ? "It comes with AMC." : tier === "signed" ? "It is signed with a key that this computer trusts." : tier === "reviewed" ? "This version was accepted on this computer." : "It belongs to this project, and this folder is trusted.",
    ...(skill.userInvocable !== false ? [] : [skill.disableModelInvocation === true ? "Only an AI could start it, and no AI may start it by itself, so nobody uses it now."
      : `Only the AI can start it, not a person with /${skill.name}.`])
  ].join(" ") };
}

/** Why a skill does not load, and what a person can do. `scan` is of its files. */
function whenHeld(held: HeldSkill, acceptedBefore: boolean, scan: SkillTreeScan | null, flagged: boolean): Pick<SkillCard, "state" | "why"> {
  switch (held.state) {
    case "rejected": return { state: "refused", why: "A person stopped it. Its files are where they were; accept it to use it." };
    case "floor": return { state: "refused", why: "The rules of this organisation let AMC use signed skills only." };
    case "unreadable": return { state: "refused", why: sentence(held.reason) };
    case "changed-this-session": return { state: "changed", why: "Its files changed while AMC read them. Open the list again." };
    default: {
      if (flagged) return { state: "refused", why: TERMINAL_ONLY };
      const first = scan?.flagged === true ? "AMC's scan found something in its files. Read those places first."
        : scan?.opaque === true ? "It holds a file that AMC cannot read as text. Look at that file yourself first." : null;
      if (acceptedBefore) return { state: "changed", why: `Its files changed after it was accepted. ${first ?? "Read it again."}` };
      return { state: "waiting", why: first ?? "Nobody has accepted it on this computer yet. Read it first." };
    }
  }
}

/** What is different here from the program that the text was written for, and which copy of a name counts. `winner` is the place of the copy that loads instead. */
function whatElse(one: GovernedSkill | HeldSkill, skill: Skill | undefined, state: SkillState, winner: string | undefined): readonly string[] {
  const hidden = one.governance.shadows.filter(place => !isReadyPlace(place)), others = hidden.map(oneLine).join(", ");
  const linked = "state" in one && one.state === "unreadable" && one.reason.endsWith("symbolic-link skill source refused");
  return [
    ...(skill === undefined ? [] : [
      ...(/!`[^`\n]+`/.test(skill.body) ? ["This text wants to start a program. AMC does not do that. The AI reads the words as they stand."] : []),
      ...(skill.closesWholeTools === true ? ["It closes only some uses of a tool. AMC closes the whole tool."] : []),
      ...[strangeToolWords(skill.disallowedTools ?? [])].filter(words => words !== null)]),
    ...(winner !== undefined ? [`Another copy with this name counts: ${oneLine(winner)}`] : []),
    ...(linked && hidden.some(place => place.startsWith(sharedAgentsFolder("skills") + sep)) ? ["A link with this name hides the skill in ~/.agents/skills. Take the link away, and AMC can use that skill."]
      : hidden.length > 0 && (state === "ready" || state === "waiting") ? [`This one counts, and not the other ${hidden.length === 1 ? "copy" : "copies"} with this name: ${others}`] : []),
    ...(hidden.length < one.governance.shadows.length ? ["It takes the place of the one that comes with AMC."] : [])
  ];
}

/** Whether a file of it usually holds keys, so that AMC shows no text of it. Then its yes needs a look at that file first. */
const holdsClosedFile = (skill: Skill | undefined, scan: SkillTreeScan): boolean =>
  skill !== undefined && scan.files.some(({ path }) => path !== basename(skill.sourcePath) && isClosedPath(path));
const hintOf = (skill: Skill | undefined): string | null => skill?.argumentHint === undefined ? null : oneLine(skill.argumentHint);
function entryOf(one: GovernedSkill | HeldSkill, memory: Memory, inspection?: SkillInspection, winner?: string): SkillEntry {
  const { name, governance: { treeSha256: digest, scope } } = one;
  const skill = "state" in one ? one.skill : one;
  const place = skill === undefined ? realSkillPath(one.sourcePath) : placeOfSkill(skill);
  const scan = inspection?.scan ?? null, flagged = inspection?.instructions != null;
  const { state, why } = "state" in one ? whenHeld(one, memory.acceptedBefore(place), scan, flagged) : whenLoaded(one, flagged);
  return { place, ...(inspection && { inspection }), decided: memory.review(place, digest)?.decision ?? null, ...(skill === undefined ? {} : { skill }), card: {
    name: oneLine(name), about: oneLine(skill?.description ?? ""), from: memory.from(name, place, digest, scope), state, why: [why, ...whatElse(one, skill, state, winner)].join(" "),
    start: state === "ready" && skill?.userInvocable !== false ? `/${name}` : null, hint: hintOf(skill),
    files: scan?.files.length ?? (skill?.kind === "command" ? 1 : 0), digest, ...memory.accepted(place, digest), onlyWhenAsked: one.governance.onlyWhenAsked ?? null,
    fitsTheList: state === "waiting" && digest !== null && !flagged && scan !== null && !scan.flagged && !scan.opaque && !holdsClosedFile(skill, scan) } };
}

function entryOfRemoved(removed: RemovedSkill, memory: Memory, reading: SkillReading): SkillEntry {
  const files: SkillFolderFile[] = [], { skill } = removed, place = placeBefore(removed);
  const tree = skillTreeDigest(skill, files, reading.read), digest = tree === TREE_CHANGED ? null : tree;
  const inspection = reading.name === undefined ? undefined : { files, scan: scanSkillFiles(files, basename(skill.sourcePath)),
    instructions: scanSkill(skill, files.find(file => file.path === basename(skill.sourcePath))?.bytes.toString("utf8") ?? "") };
  return { place, decided: null, skill, removed, ...(inspection && { inspection }), card: { name: skill.name, about: oneLine(skill.description), from: memory.from(skill.name, place, digest, "amc"),
    state: "refused", why: "It was removed. AMC keeps its files, and accepting it brings it back.", start: null, hint: hintOf(skill),
    files: files.length || 1, digest, acceptedBy: null, acceptedUser: null, acceptedAt: null, onlyWhenAsked: null, fitsTheList: false, fromList: false } };
}

/** Whether this project has a folder for skills or commands at all. Without one there is nothing to trust the project for. */
function bringsSkills(workspace: string): boolean {
  try {
    return workspaceSkillRoots(workspace, "", { ignoreFolderTrust: true }).some(root => [dirname(root), ...[".claude", ".pi"].map(one => join(dirname(dirname(root)), one))]
      .some(place => existsSync(join(place, "skills")) || existsSync(join(place, commandFolderIn(place)))));
  } catch { return true; }
}

interface Desk { readonly entries: readonly SkillEntry[]; readonly notes: readonly string[]; readonly allOnlyWhenAsked: boolean }

function* readDesk(workspace: string, name: string | undefined, read: SkillReading["read"]): Generator<void, Desk> {
  const inspections = new Map<string, SkillInspection>();
  const reading: SkillReading = { ...(name !== undefined && { name }), read, inspect: (skill, inspection) => {
    inspections.set(skill.sourcePath, name === undefined ? { ...inspection, files: [] } : inspection);
  } };
  const memory = new Memory(), catalog = yield* governedSkillSteps(workspaceSkillRoots(workspace), {}, reading);
  const broken = catalog.problems.map((problem): HeldSkill => ({ name: problem.name, kind: "unknown", sourcePath: problem.sourcePath, state: "unreadable",
    reason: `it could not be read: ${oneLine(problem.reason)}`, governance: { tier: "unreviewed", scope: "amc", treeSha256: null, origin: null, shadows: [] } }));
  const found = [...catalog.skills, ...catalog.held, ...broken];
  const standing = found.filter(one => !one.name.startsWith("*")).map(one => entryOf(one, memory, inspections.get(one.sourcePath), "state" in one ? catalog.skills.find(loads => loads.name === one.name)?.sourcePath : undefined));
  const version = ({ card }: SkillEntry): string => `${card.name}\n${card.digest}`;
  // One card for a version: the one that stands, or the one removed last.
  const seen = new Set(standing.map(version));
  const switches = readSkillSwitches();
  const removed = removedSkills(resolveAmcHome(), { read, ...(name !== undefined && { onlyName: name }) }).map(one => entryOfRemoved(one, memory, reading)).filter(one => !seen.has(version(one)) && seen.add(version(one)));
  return {
    entries: [...standing, ...removed].sort((a, b) => a.card.name.localeCompare(b.card.name)),
    allOnlyWhenAsked: switches === "corrupt" || switches.all !== undefined,
    notes: [
      ...(switches === "corrupt" ? [`AMC cannot read ${join(resolveAmcHome(), SKILL_SWITCHES_REL)}, so no AI starts a skill by itself. Move that file aside, then choose again.`] : []),
      ...(admitFolderContent(resolve(workspace)).loaded || !bringsSkills(workspace) ? [] : ["Nobody has trusted this project's folder on this computer, so the skills in it are not read. In a terminal: amc trust workspace"]),
      ...found.filter((one): one is HeldSkill => one.name.startsWith("*")).map(one => sentence(`AMC could not read ${oneLine(one.sourcePath) || "everything"}: ${inPlainWords(one.reason)}`))
    ]
  };
}

export function lookUpSkills(workspace: string, name: string, read = skillReader(true)): Desk {
  return finishCatalog(readDesk(workspace, name, read));
}

/** A skill with `paths` is told about later in a chat, so it is not counted here. */
function byItself(workspace: string, { entries, allOnlyWhenAsked }: Desk): SkillsByItself {
  const { told, leftOut } = toldAndLeftOut(entries.filter(({ card, skill }) => card.state === "ready" && card.onlyWhenAsked === null && skill?.paths === undefined));
  return { tool: skillToolState(workspace), onlyWhenAsked: allOnlyWhenAsked, told: told.length, leftOut: leftOut.map(one => one.card.name) };
}
const cards = (workspace: string, desk: Desk): SkillList => ({ skills: desk.entries.map(one => one.card), byItself: byItself(workspace, desk), notes: desk.notes, counts: SKILLS_COUNT });

export function listSkills(workspace: string): SkillList {
  return cards(workspace, finishCatalog(readDesk(workspace, undefined, skillReader(false))));
}

/** Let Studio serve other requests between batches without sharing a catalog between people. */
export async function listSkillsForPage(workspace: string): Promise<SkillList> {
  const walk = readDesk(workspace, undefined, skillReader(false));
  let count = 0;
  for (let step = walk.next(); ; step = walk.next()) {
    if (step.done) return cards(workspace, step.value);
    if (++count % 32 === 0) await setImmediate();
  }
}

/** What the scan found stands after it: a yes covers this file too, and a finding names a kind and a line, never the text. */
const CLOSED_FILE = "This file usually holds keys, so AMC does not show its text. Look at it yourself before you accept the skill.";

/** Every file of this version as a person may read it, the one with the instructions first. */
function shownFiles({ skill, inspection }: SkillEntry): SkillPaperFile[] {
  if (!skill || !inspection) throw changedMeanwhile("SKILL_CHANGED");
  const main = basename(skill.sourcePath);
  return inspection.files.map(({ path, bytes }, index): SkillPaperFile => {
    const { kind, findings } = inspection.scan?.files[index] ?? scanSkillFile("SKILL.md", bytes);
    if (path !== main && isClosedPath(path)) return { path, bytes: bytes.length, kind, text: null, found: `${CLOSED_FILE}${findings === "" ? "" : ` In it: ${foundIn(findings)}.`}` };
    const instructions = path === main ? inspection.instructions : null;
    return { path, bytes: bytes.length, kind, text: kind === "text" ? bytes.toString("utf8") : null,
      found: foundIn([...(instructions === null ? [] : [describeUntrustedFindings(instructions.findings)]), ...(findings === "" ? [] : [findings])].join("; ")) };
  }).sort((a, b) => Number(b.path === main) - Number(a.path === main));
}

const addressesOf = (files: readonly SkillPaperFile[]): ReturnType<typeof addressesIn> => addressesIn(files.flatMap(file => file.text ?? []));
/** What AMC keeps with a yes to exactly this version: a later version is compared with it. */
export const addressesToRemember = (entry: SkillEntry): string[] | undefined => rememberAddresses(addressesOf(shownFiles(entry)));

function paperOf(entry: SkillEntry): SkillPaper {
  const { card, place, skill } = entry;
  const limits: SkillLimits = { closedTools: toolsClosedWith(skill?.disallowedTools ?? []), onlyAfterFiles: skill?.paths ?? [], onlyWhenYouAsk: skill?.disableModelInvocation === true, notInTheMenu: skill?.userInvocable === false };
  if (skill === undefined || card.digest === null) return { skill: card, place, text: null, found: "", limits, addresses: null, files: [] };
  const files = shownFiles(entry), leftOut = files.filter(file => file.text === null).map(file => file.path);
  return { skill: card, place, text: files[0]?.text ?? null, found: files[0]?.found ?? "", limits, files,
    addresses: describeAddresses(addressesOf(files), new Memory().addressesBefore(place, card.digest), leftOut) };
}

/**
 * One skill to read before a decision, or null when there is none with this name. Two places can hold a skill of one name;
 * the digest says which is meant, and is refused when no place holds that version any more.
 */
export function showSkill(workspace: string, name: string, digest?: string): SkillPaper | null {
  const named = lookUpSkills(workspace, name).entries.filter(one => one.card.name === name);
  const entry = digest === undefined ? named[0] : named.find(one => one.card.digest === digest);
  if (entry === undefined && named.length > 0) throw changedMeanwhile("SKILL_CHANGED");
  return entry === undefined ? null : paperOf(entry);
}
