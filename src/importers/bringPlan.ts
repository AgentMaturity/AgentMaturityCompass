import { lstatSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { scopedMcpDirs } from "../mcp/mcpScopes.js";
import { sentence } from "../skills/skillDesk.js";
import { realSkillPath } from "../skills/skillTrustStore.js";
import { changedMeanwhile } from "../studio/localOwner.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { keptAlways } from "../you/alwaysText.js";
import { AboutYouError } from "../you/aboutYouStore.js";
import { canonicalize } from "../utils/json.js";
import { bringPlaces, lookInto, type BringPlaces } from "./bringFinder.js";
import { cutLines } from "./bringLines.js";
import { planTool, toolId, toolNamesTaken } from "./bringMcp.js";
import { HomeShelf, planCommand, planSkill } from "./bringSkill.js";
import { comesAlong, LINK, staysBehind, type BringItem, type BringKind, type BringSource, type Planned, type ProgramId, type Shown, type Stays } from "./bringTypes.js";
import { homeRefusal } from "./configImport.js";

/**
 * What a copy from another program would bring. The preview shows it, and the copy makes it again, compares it thing by
 * thing with what a preview showed, and writes only what this second reading holds. So a person never copies anything
 * else than what they saw. A plan reads, and changes nothing.
 */
export interface PlannedThing extends Planned {
  readonly item: BringItem;
  /** The folder of the program it comes from. */
  readonly folder: string;
  /** Of all that a person was shown about it, and of the bytes that a copy writes. */
  readonly digest: string;
}
/** `stays` is what never comes along from this program, whatever a person chose. */
interface BringPlan { readonly from: ProgramId; readonly stays: readonly Stays[]; readonly things: readonly PlannedThing[] }
type PreviewItem = Omit<BringItem, "size"> & Shown;
interface BringPreview { readonly from: ProgramId; readonly digest: string; readonly items: readonly PreviewItem[]; readonly stays: readonly Stays[] }

const MOST_BYTES = 32 * 1024 * 1024, TEXT_BYTES = 256 * 1024;
const TOO_MUCH = "This is more than AMC copies at once. Copy the others first, then look again.";
const SAME_NAME = "Another one there has this name too, and comes first. AMC keeps one of a name.";
const sameId = (id: string): string => `In AMC it would be called ${id}, like another one there that comes first. AMC keeps one of a name.`;
/** What a copy takes. The lines of an instruction or a note go to About you one by one, from the page. */
export const isCopied = (kind: BringKind): boolean => kind === "skill" || kind === "command" || kind === "tool";

/** An instruction as one text for every AI, or why it cannot be one. */
function wholeText(name: string, words: string): { readonly text: string | null; readonly stays: readonly Stays[] } {
  try { return { text: keptAlways(words), stays: [] }; } catch (error) {
    if (!(error instanceof AboutYouError)) throw error;
    return { text: null, stays: [{ what: `${name} as one text`, why: error.message }] };
  }
}

function planLines({ item: { kind, name }, root, rel }: BringSource): Planned {
  const stat = lstatSync(join(root, rel));
  if (stat.isSymbolicLink()) return staysBehind(LINK);
  if (stat.size > TEXT_BYTES) return staysBehind(`It is larger than ${TEXT_BYTES / 1024} KiB.`);
  const bytes = readContainedOrNull(root, rel, TEXT_BYTES);
  if (bytes === null) return staysBehind("AMC could not read it.");
  const words = bytes.toString("utf8"), { lines, leftOut } = cutLines(words, kind === "note" ? "work" : "answers", true);
  const whole = kind === "instructions" ? wholeText(name, words) : { text: null, stays: [] };
  return lines.length === 0 && whole.text === null ? staysBehind("It holds no line that says something about you.")
    : comesAlong(null, { text: whole.text, lines, leftOut: [...leftOut, ...whole.stays], changed: ["It comes as single lines, and you choose which ones AMC keeps."] });
}

const weightOf = ({ shown, copy }: Planned): number =>
  (copy?.kind === "skill" ? copy.files.reduce((sum, file) => sum + file.bytes.length, 0) : shown.text?.length ?? 0) + shown.lines.reduce((sum, line) => sum + (line.text?.length ?? 0), 0);

/** Plans these things of one program, in the order in which AMC lists them. Throws when one of them is not there any more. */
export async function planBring(workspace: string, from: ProgramId, ids: readonly string[], places: BringPlaces = bringPlaces(workspace)): Promise<BringPlan> {
  const { things: all, stays } = lookInto(from, places) ?? { things: [], stays: [] }, wanted = new Set(ids), chosen = all.filter(one => wanted.has(one.item.id));
  if (chosen.length !== wanted.size) throw changedMeanwhile("BRING_CHANGED");
  const home = realSkillPath(resolveAmcHome()), closed = homeRefusal(home), shelf = new HomeShelf(home), taken = toolNamesTaken(scopedMcpDirs(workspace));
  const claimed = new Set<string>();
  const plan = (one: BringSource): Planned => {
    const { kind, name } = one.item;
    if (!isCopied(kind)) return planLines(one);
    if (closed !== null) return staysBehind(sentence(closed));
    const id = kind === "tool" ? toolId(name) : null;
    const key = kind === "tool" ? `tool:${id}` : `skill:${name.toLowerCase()}`;
    if (claimed.has(key)) return staysBehind(id === null ? SAME_NAME : sameId(id));
    const result = kind === "tool" ? planTool(one, id, taken) : kind === "skill" ? planSkill(one, shelf) : planCommand(one, shelf);
    if (result.copy !== null) claimed.add(key);
    return result;
  };
  const things: PlannedThing[] = [];
  let bytes = 0;
  for (const one of chosen) {
    await setImmediate(); // Reading many folders does not keep the pages of this Studio waiting.
    let planned: Planned;
    try { planned = bytes > MOST_BYTES ? staysBehind(TOO_MUCH) : plan(one); } catch { planned = staysBehind("AMC could not read it."); }
    bytes += weightOf(planned);
    if (bytes > MOST_BYTES) planned = staysBehind(TOO_MUCH);
    const fingerprint = canonicalize({ id: one.item.id, shown: planned.shown, copy: planned.copy?.digest ?? null });
    things.push({ ...planned, item: one.item, folder: join(one.root, one.rel.split("/")[0]!), digest: sha256Hex(fingerprint) });
  }
  return { from, stays, things };
}

const MOST_PREVIEWS = 32;
/** The digest of each thing in the last previews, by the digest of the whole preview. Gone when Studio stops: then a person looks again. */
const previews = new Map<string, ReadonlyMap<string, string>>();

export function previewOf({ from, stays, things }: BringPlan): BringPreview {
  const digest = sha256Hex(canonicalize({ type: "amc.bring", version: 1, from, things: things.map(one => one.digest) }));
  previews.delete(digest);
  previews.set(digest, new Map(things.map(one => [one.item.id, one.digest])));
  for (const old of previews.keys()) { if (previews.size <= MOST_PREVIEWS) break; previews.delete(old); }
  return { from, digest, items: things.map(({ item: { id, kind, name }, shown }) => ({ id, kind, name, ...shown })), stays };
}

/** Is everything in this plan exactly as the preview with this digest showed it? A person may choose fewer things than they saw. */
export function asShown({ things }: BringPlan, digest: string): boolean {
  const shown = previews.get(digest);
  return shown !== undefined && things.every(one => shown.get(one.item.id) === one.digest);
}
