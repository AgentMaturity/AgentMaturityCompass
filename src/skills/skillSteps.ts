import { keptSkillFile } from "../console/assets/keptSkill.js";
import { houseChanged } from "../org/houseEvents.js";
import { join, sep } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { getMode } from "../mode/mode.js";
import { describeUntrustedFindings } from "../shield/injection/untrustedTextScan.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeContained } from "../utils/containedFs.js";
import { agentMarker } from "../vault/operatorContext.js";
import { identifiersIn } from "../you/aboutYouText.js";
import { addressesIn, rememberAddresses } from "./skillAddresses.js";
import { judgeSkillFile, skillReader } from "./skillCatalog.js";
import { DECIDERS_REL, noteSkillDecider, readSkillDeciders, type SkillDecider } from "./skillDeciders.js";
import { addressesToRemember, foundIn, lookUpSkills, sentence, type SkillCard, type SkillEntry } from "./skillDesk.js";
import { isReadyPlace } from "./readyTasks.js";
import { scanSkill } from "./skillPrompt.js";
import { bringSkillBack, isTaken, setSkillAside } from "./skillsRemoved.js";
import { skillFilesDigest } from "./skillTree.js";
import { keyLineOf } from "./skillTreeScan.js";
import { readSkillTrust, realSkillPath, recordSkillReview, reviewKey, SKILL_TRUST_REL } from "./skillTrustStore.js";

type Person = Pick<LocalOwner, "userId" | "username">;

/**
 * What a person does with a skill on AMC's page: accept it, remove it, or keep a text from a chat as a new one. A step is
 * planned first, reading only, so whatever
 * stands in its way is said before a password is asked for. `run` does it afterwards. The caller checks the password and
 * writes the signed row of evidence in between (src/api/skillsRouter.ts).
 */
export interface SkillStep {
  readonly digest: string;
  /** Where this version stands: folders, or command files. */
  readonly places: readonly string[];
  /** The version that this one takes the place of, or the one that it is a copy of. */
  readonly before?: string;
  readonly copyOf?: string;
  /** Does it and returns the skill as it is now. */
  readonly run: (by: Person, how?: { readonly fromList: true }) => SkillCard;
}

const nothingChanged = (text: string): string => `${text} Nothing was changed.`;

/** Refuses what no password can change: an agent's process, and records that cannot be read. `nothing` says what did not happen. */
export function refuseBeforeDeciding(workspace: string, nothing = "Nothing was changed."): void {
  if (agentMarker() !== null) throw new StepRefusal(403, "AGENT_REFUSED", `An AI agent started AMC here, and an agent cannot decide about skills. Start AMC yourself, in your own terminal. ${nothing}`);
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_REFUSED", `This workspace is in agent mode, so nobody can decide about skills here. ${nothing}`);
  for (const [read, rel] of [[readSkillTrust, SKILL_TRUST_REL], [readSkillDeciders, DECIDERS_REL]] as const) {
    if (read() === "corrupt") throw new StepRefusal(409, "SKILL_RECORDS_UNREADABLE", `AMC cannot read ${join(resolveAmcHome(), rel)}. Move that file aside, then try again. ${nothing}`);
  }
}

/** `addresses` are the ones of exactly this version. */
export function accept(name: string, place: string, digest: string, addresses: string[] | undefined, workspace: string, by: Person, how: Pick<SkillDecider, "fromChat" | "fromList"> = {}): void {
  const { at } = recordSkillReview({ name, sourcePath: place, treeSha256: digest, decision: "accepted" }, workspace);
  noteSkillDecider(reviewKey(place, digest), { by: "page", user: by.userId, name: by.username, at, ...(addresses === undefined ? {} : { addresses }), ...how });
}

/** Stops this version, and takes it out of AMC's home when it stands there. Another program's folder is left as it is. */
function remove({ card: { name }, place, skill }: SkillEntry, digest: string, workspace: string): void {
  recordSkillReview({ name, sourcePath: place, treeSha256: digest, decision: "rejected" }, workspace);
  if (skill !== undefined && place.startsWith(realSkillPath(resolveAmcHome()) + sep)) setSkillAside(skill);
}

/** More places than one version of a skill can stand at: the folders of a deep project, its parents and the home folders. */
const MOST_PLACES = 512;

export function planSkillDecision(workspace: string, name: string, digest: string, decision: "accept" | "remove"): SkillStep {
  refuseBeforeDeciding(workspace);
  const reader = skillReader(true);
  const named = lookUpSkills(workspace, name, reader).entries.filter(one => one.card.name === name);
  if (named.length === 0) throw new StepRefusal(404, "SKILL_UNKNOWN", "AMC has no skill with this name. Open the list again.");
  const read = (entries: readonly SkillEntry[]): SkillEntry[] => entries.filter(one => one.card.name === name && one.card.digest === digest);
  const meant = read(named);
  if (meant.length === 0) throw changedMeanwhile("SKILL_CHANGED");
  if (meant.some(one => isReadyPlace(one.place))) throw new StepRefusal(409, "SKILL_COMES_WITH_AMC", nothingChanged("This skill comes with AMC. Write your own with the same name, and yours takes its place."));
  if (decision === "accept" && meant.every(one => one.removed !== undefined && isTaken(one.place))) {
    throw new StepRefusal(409, "SKILL_PLACE_TAKEN", nothingChanged("Another skill with this name stands in its place. Remove that one first."));
  }
  return { digest, places: meant.map(one => one.place), run: (by, how) => {
    // One place at a time, reading again after each: a skill can hide another copy of the same version below it.
    for (let left = MOST_PLACES; left > 0; left--) {
      const now = read(lookUpSkills(workspace, name, reader).entries), standing = now.filter(one => one.removed === undefined);
      const next = decision === "remove" ? standing.find(one => one.decided !== "rejected") : standing.find(one => one.decided !== "accepted");
      if (next !== undefined) { if (decision === "accept") accept(name, next.place, digest, next.skill && addressesToRemember(next), workspace, by, how); else remove(next, digest, workspace); }
      else if (decision === "accept" && standing.length === 0 && now[0]?.removed !== undefined) bringSkillBack(now[0].removed);
      else if (now[0] !== undefined) return now[0].card;
      else break;
    }
    throw new StepRefusal(409, "SKILL_CHANGED", "Its files changed while AMC worked on it. Open the list again and look at its state.");
  } };
}

/**
 * The line of the first key in a text from a chat, or null: known by its shape, or by a word such as "api key" or
 * "password" beside it. "If the password is wrong" holds none, so a word with a digit must stand there too.
 */
export function keyLineIn(text: string): number | null {
  const at = text.split("\n").findIndex(line => /(?<!\S)(?=\S{4})\S*\d/.test(line) && identifiersIn(line).includes("a key or a password"));
  return keyLineOf(text) ?? (at < 0 ? null : at + 1);
}

/**
 * A way of working that a person keeps from a chat. They have read the text and changed it, so this one step also accepts
 * it. It is refused when no chat in the browser would use it, and when it holds a key: every chat that uses it would send
 * that key to an AI company.
 */
export function planKeptSkill(workspace: string, { name, about, text, blanks = [] }: { readonly name: string; readonly about: string; readonly text: string; readonly blanks?: readonly string[] }): SkillStep {
  refuseBeforeDeciding(workspace);
  const refuse = (status: 400 | 409, code: string, why: string): StepRefusal => new StepRefusal(status, code, `${why} Nothing was saved.`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw refuse(400, "SKILL_UNREADABLE", "A name can have up to 64 letters, digits, - and _, and no spaces. For example: weekly-letter.");
  if (!text.trim()) throw refuse(400, "SKILL_UNREADABLE", "Write the steps the skill should follow.");
  if (!about.trim() || /[\r\n\u0085\u2028\u2029]/u.test(about)) throw refuse(400, "SKILL_UNREADABLE", "Its description must be one line of text.");
  const file = Buffer.from(keptSkillFile({ name, about, text, blanks: [...blanks] })), digest = skillFilesDigest([{ path: "SKILL.md", bytes: file }]);
  const home = realSkillPath(resolveAmcHome()), rel = `skills/${name}`, place = join(home, rel);
  const skill = judgeSkillFile(name, "skill", join(place, "SKILL.md"), file);
  if ("reason" in skill) throw refuse(400, "SKILL_UNREADABLE", sentence(skill.reason));
  if (skill.description !== about) throw refuse(400, "SKILL_UNREADABLE", "Its description must be one line of text.");
  if (isTaken(place) || lookUpSkills(workspace, name).entries.some(one => one.removed === undefined && one.card.name.toLowerCase() === name.toLowerCase())) {
    throw refuse(409, "SKILL_NAME_TAKEN", "There is already a skill with this name. Choose another name.");
  }
  // The person sees the steps without the generated frontmatter. Count lines in those steps.
  const flagged = scanSkill(skill, skill.body), key = keyLineIn(text);
  if (flagged !== null) throw refuse(409, "SKILL_FLAGGED", `AMC's scan found ${foundIn(describeUntrustedFindings(flagged.findings))}, so no chat would use it. Change it, then keep it again.`);
  if (key !== null || keyLineIn(about) !== null) {
    throw refuse(409, "SKILL_HOLDS_KEY", `It holds what looks like a key or a password (${key === null ? "in the description" : `line ${key}`}). An AI company would get it with every chat that uses this skill. Take it out, then keep it again.`);
  }
  return { digest, places: [place], run: by => {
    // Accepted first, so no chat ever finds it there without that.
    accept(name, place, digest, rememberAddresses(addressesIn([file.toString("utf8")])), workspace, by, { fromChat: true });
    writeContained(home, `${rel}/SKILL.md`, file, 0o600, "create");
    houseChanged(resolveAmcHome(), "SKILLS_CHANGED");
    const kept = lookUpSkills(workspace, name).entries.find(one => one.place === place && one.card.digest === digest);
    if (kept === undefined) throw new StepRefusal(409, "SKILL_CHANGED", "Its file changed while AMC saved it. Open the list again and look at its state.");
    return kept.card;
  } };
}
