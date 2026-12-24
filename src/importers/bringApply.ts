import { houseChanged } from "../org/houseEvents.js";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { scopedMcpDirs, writeScopedMcpConfig } from "../mcp/mcpScopes.js";
import { SKILL_CATALOG_LIMITS } from "../skills/skillCatalog.js";
import { isTaken } from "../skills/skillsRemoved.js";
import { readSkillFolder, SKILL_SIGNATURE_FILE, skillTreeDigest } from "../skills/skillTree.js";
import { markSkills, readSkillTrust, realSkillPath, reviewKey } from "../skills/skillTrustStore.js";
import { StepRefusal } from "../studio/localOwner.js";
import { ensureContainedDir, readContainedOrNull, renameContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import type { PlannedThing } from "./bringPlan.js";
import { PROGRAM_IDS, type Copy, type ProgramId } from "./bringTypes.js";
import { placeSkill } from "./configImport.js";

/**
 * Copies what a person chose into AMC's home, and takes one such copy back (docs/NATIVE_SKILLS.md). It writes only the
 * bytes of the plan and starts nothing. Everything it adds waits: a skill or command for a person's yes, a tool program for
 * its review. Taking back destroys nothing either: it moves what is still as it was copied into a folder that no run reads.
 * A tool program of the open folder is saved in that folder's `.amc`, and everything else in AMC's home.
 */
interface LeftBehind { readonly name: string; readonly why: string }
type Ready = PlannedThing & { readonly copy: Copy };
const isReady = (one: PlannedThing): one is Ready => one.copy !== null;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** One thing that a copy added: its place in AMC's home or in the `.amc` of the folder `here`, and what stood there right after. */
const addedSchema = z.strictObject({ name: z.string(), rel: z.string().regex(/^(?:skills\/[\w-]+|commands\/(?:[\w-]+\/)?[\w-]+\.md|mcp\/[\w-]+\.json)$/), digest, here: z.string().optional() });
const listSchema = z.strictObject({ v: z.literal(1), at: z.iso.datetime(), from: z.enum(PROGRAM_IDS), added: z.array(addedSchema) });
type Added = z.infer<typeof addedSchema>;

const UNDO_ID = /^[a-f0-9]{32}$/, LISTS = "state/bring", LIST_BYTES = 4 * 1024 * 1024;
const listOf = (id: string): string => `${LISTS}/${id}.json`;
const homeNow = (): string => realSkillPath(resolveAmcHome());

function placeOf({ item: { name }, copy }: Ready): string {
  if (copy.kind === "tool") return `mcp/${copy.config.server.id}.json`;
  return copy.kind === "skill" ? `skills/${name}` : `commands/${name.replace(":", "/")}.md`;
}

/** The folder in which the place of a thing begins. */
const rootOf = (home: string, { here }: Pick<Added, "here">): string => here === undefined ? home : join(here, ".amc");

/** What stands at a place in AMC's home now, or null when nothing does or AMC cannot read it whole. */
function digestAt(home: string, rel: string): string | null {
  try {
    if (!rel.startsWith("skills/")) { const bytes = readContainedOrNull(home, rel, SKILL_CATALOG_LIMITS.totalBytes); return bytes === null ? null : sha256Hex(bytes); }
    const read = readSkillFolder(join(home, rel)), main = "files" in read ? read.files.find(file => file.path === "SKILL.md") : undefined;
    return main === undefined ? null : skillTreeDigest({ directory: join(home, rel), digest: sha256Hex(main.bytes), sourcePath: join(home, rel, "SKILL.md") });
  } catch { return null; }
}

/** Adds one thing. It never replaces anything. */
function add(home: string, workspace: string, { rel, here }: Added, copy: Copy): void {
  if (isTaken(join(rootOf(home, { here }), rel))) throw new StepRefusal(409, "BRING_TAKEN", "Something with this name came to AMC meanwhile. Nothing was replaced.");
  if (copy.kind === "tool") writeScopedMcpConfig(scopedMcpDirs(workspace), copy.scope, copy.config);
  else if (copy.kind === "command") writeContained(home, rel, copy.bytes, 0o600, "create");
  else placeSkill(home, basename(rel), temporary => { for (const { path, bytes } of copy.files) writeContained(home, `${temporary}/${path}`, bytes, 0o600); });
  if (copy.kind === "command") houseChanged(resolveAmcHome(), "SKILLS_CHANGED");
  if (digestAt(rootOf(home, { here }), rel) !== copy.digest) throw new StepRefusal(409, "BRING_CHANGED", "It changed while AMC copied it. Look at it in AMC.");
}

/** Writes a row about this step of a person. */
export type BringRecorder = (auditType: string, payload: Record<string, unknown>) => Promise<void>;
/** One digest over the digests of these things, in the order of the list that takes the copy back. A signed row has room for it, however many they are. */
export const overAll = (things: readonly { readonly digest: string }[]): string => sha256Hex(things.map(one => one.digest).join("\n"));

/** Copies what is ready among these things. The row comes first, so there is no copy without one. */
export async function bringThings(workspace: string, from: ProgramId, things: readonly PlannedThing[], record: BringRecorder): Promise<Brought & { readonly undo: string | null }> {
  const ready = things.filter(isReady), behind = things.filter(one => !isReady(one)).map(one => ({ name: one.item.name, why: one.shown.why ?? "" }));
  if (ready.length === 0) return { added: [], left: behind, undo: null };
  const undo = newUndoId(), count = (kind: string): number => ready.filter(one => one.item.kind === kind).length;
  await record("BRING_APPLIED", { from, undo, skills: count("skill"), commands: count("command"), tools: count("tool"), digest: overAll(ready.map(one => one.copy)) });
  const { added, left } = await copyThings(workspace, undo, from, ready);
  if (left.length > 0) await record("BRING_INCOMPLETE", { undo, step: "copy", done: added.length, of: ready.length, digest: overAll(added) });
  return { added, left: [...behind, ...left], undo: added.length === 0 ? null : undo };
}

interface Brought { readonly added: readonly Added[]; readonly left: readonly LeftBehind[] }
const NOT_SAVED = "AMC could not save it in its own folder.";

/** `id` is what takes this copy back. The list for that is written first, so nothing is copied that cannot be taken back. */
async function copyThings(workspace: string, id: string, from: ProgramId, things: readonly Ready[]): Promise<Brought> {
  const home = homeNow(), at = new Date().toISOString(), planned = things.map(one => ({ one, added: { name: one.item.name, rel: placeOf(one), digest: one.copy.digest,
    ...(one.copy.kind === "tool" && one.copy.scope === "project" ? { here: realSkillPath(workspace) } : {}) } }));
  const write = (added: Added[]): void => writeContained(home, listOf(id), `${JSON.stringify({ v: 1, at, from, added } satisfies z.infer<typeof listSchema>)}\n`, 0o600);
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 }); // On a new computer this can be the first thing that AMC saves there.
    write(planned.map(({ added }) => added));
    // Marked before the copy, so a skill that reaches its place always says which program it came from.
    for (const folder of new Set(things.map(one => one.folder))) {
      markSkills(planned.filter(({ one }) => one.folder === folder && one.copy.kind !== "tool").map(({ added }) => join(home, added.rel)), { origin: "imported", from: folder });
    }
  } catch { return { added: [], left: things.map(one => ({ name: one.item.name, why: NOT_SAVED })) }; }
  const added: Added[] = [], left: LeftBehind[] = [];
  for (const { one, added: next } of planned) {
    await setImmediate();
    try { add(home, workspace, next, one.copy); added.push(next); }
    catch (error) { left.push({ name: next.name, why: error instanceof StepRefusal ? error.message : NOT_SAVED }); }
  }
  if (left.length > 0) try { write(added); } catch { /* The first list stands. What is not there is passed over when the copy is taken back. */ }
  return { added, left };
}

const newUndoId = (): string => randomBytes(16).toString("hex");

interface TakingBack {
  readonly from: ProgramId;
  readonly things: readonly Added[];
  /** What stays, because it is not as it was copied any more. */
  readonly left: readonly LeftBehind[];
  readonly run: () => Promise<{ readonly takenBack: number; readonly left: readonly LeftBehind[]; readonly kept: string | null }>;
}

/** Why one thing is not taken back, or null. */
function whyItStays(home: string, { rel, digest: copied, here }: Added): string | null {
  const root = rootOf(home, { here }), place = join(root, rel), now = digestAt(root, rel);
  if (now === null && !existsSync(place)) return "It is not there any more.";
  if (now !== copied || isTaken(`${place}.sig`) || (rel.startsWith("skills/") && isTaken(join(place, SKILL_SIGNATURE_FILE)))) return "It changed after AMC copied it.";
  const trust = rel.startsWith("mcp/") ? null : readSkillTrust();
  if (trust === "corrupt") return "AMC cannot read which skills were accepted.";
  return trust?.reviews[reviewKey(place, copied)]?.decision === "accepted" ? "It was accepted since. Remove it under Skills." : null;
}

/** Looks what one copy added and what of it is still as it was. `run` moves that away; it reads each thing again first. */
export function planTakingBack(workspace: string, id: string): TakingBack {
  const home = homeNow();
  let bytes: Buffer | null = null;
  if (UNDO_ID.test(id)) try { bytes = readContainedOrNull(home, listOf(id), LIST_BYTES); } catch { /* Told below, as for an id that nobody made. */ }
  if (bytes === null) throw new StepRefusal(404, "BRING_UNKNOWN", "AMC does not know this copy, or took it back already. Nothing was changed.");
  let list: z.infer<typeof listSchema>;
  try { list = listSchema.parse(JSON.parse(bytes.toString("utf8"))); }
  catch { throw new StepRefusal(409, "BRING_UNREADABLE", "AMC cannot read what this copy added. Remove each thing under Skills. Nothing was changed."); }
  if (list.added.some(({ here }) => here !== undefined && here !== realSkillPath(workspace))) {
    throw new StepRefusal(409, "BRING_OTHER_FOLDER", "A part of this copy belongs to another folder. Take it back in AMC there. Nothing was changed.");
  }
  const split = (): { stays: LeftBehind[]; goes: Added[] } => {
    const seen = list.added.map(one => ({ one, why: whyItStays(home, one) }));
    return { stays: seen.flatMap(({ one, why }) => why === null ? [] : [{ name: one.name, why }]), goes: seen.filter(({ why }) => why === null).map(({ one }) => one) };
  };
  const { stays, goes } = split();
  return { from: list.from, things: goes, left: stays, run: async () => {
    const left = [...stays], folder = `${LISTS}/${id}`, kept = new Set<string>();
    let takenBack = 0;
    for (const one of goes) {
      await setImmediate();
      const why = whyItStays(home, one), root = rootOf(home, one);
      if (why !== null) { left.push({ name: one.name, why }); continue; }
      try {
        renameSync(join(root, one.rel), join(ensureContainedDir(root, `${folder}/${dirname(one.rel)}`), basename(one.rel)));
        kept.add(join(root, folder));
        if (!one.rel.startsWith("mcp/")) houseChanged(resolveAmcHome(), "SKILLS_CHANGED");
        takenBack += 1;
      } catch { left.push({ name: one.name, why: "AMC could not move it." }); }
    }
    if (takenBack > 0) renameContained(home, listOf(id), `${folder}/list.json`);
    return { takenBack, left, kept: kept.size === 0 ? null : [...kept].join(" and ") };
  } };
}
