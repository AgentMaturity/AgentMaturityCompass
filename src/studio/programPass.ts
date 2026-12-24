/**
 * A pass for a program of a person: it reads scores, records and states, and nothing else (docs/PROGRAM_PASS.md).
 * The list of passes is `.amc/program-passes.json` with a signature beside it, made and checked as `.amc/users.yaml` is.
 * It holds the fingerprint of a pass, never the pass. When the list does not check out, every pass is refused.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { activeUserRecord, verifyUsersConfigSignature } from "../auth/authApi.js";
import { replaceSignedList } from "../auth/signedListFiles.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { assertKeysetComplete } from "../keys/keyset.js";
import { assertPurposePublicationCurrent, capturePurposePublication } from "../keys/purposePublication.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { agentMarker } from "../vault/operatorContext.js";
import { StepRefusal } from "./localOwner.js";
import { canonicalOrigin } from "./nativeAdmission.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";

export const PASS_HEADER = "x-amc-program-pass";
export const MOST_DAYS = 90;
const MOST = 1_000;
const DAY = 86_400_000, PURPOSE = "config-signature";
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/, SECRET = /^amc_pass_[A-Za-z0-9_-]{43}$/;

const passSchema = z.strictObject({ name: z.string().regex(NAME), sha256: z.string().regex(/^[a-f0-9]{64}$/), from: z.array(z.string().max(300)).max(10),
  madeBy: z.string().max(200),
  /** The account of the owner who made it on the page. A pass from a terminal, and one of an earlier AMC, has none. */
  madeById: z.string().max(200).optional(), madeTs: z.number().int(), lastTs: z.number().int(), endedTs: z.number().int().nullable() });
const listSchema = z.strictObject({ kind: z.literal("amc-program-passes"), v: z.literal(1), passes: z.array(passSchema).max(MOST) });
type ProgramPass = z.infer<typeof passSchema>;
/** A pass as a person sees it. The fingerprint stays in the file. */
export interface ShownPass { readonly name: string; readonly from: readonly string[]; readonly madeBy: string; readonly madeTs: number; readonly lastTs: number; readonly ended: boolean; readonly usedTs: number | null }
/** Who makes or ends a pass: the owner on the page, or the account of this computer at a terminal. */
export interface PassActor { readonly by: "page" | "terminal"; readonly username: string; readonly user?: string }

const files = (workspace: string) => ({ list: join(workspace, ".amc", "program-passes.json"), signature: join(workspace, ".amc", "program-passes.json.sig") });
const usedFile = (workspace: string): string => join(workspace, ".amc", "program-passes-used.json");
const refuse = (status: 400 | 403 | 404 | 409, code: string, words: string): StepRefusal => new StepRefusal(status, code, words);
const UNCHECKED = "The list of passes does not match its signature, so AMC refuses every pass. An owner can move .amc/program-passes.json and .amc/program-passes.json.sig to another folder and make new passes.";

function bytesOf(path: string): Buffer | null {
  return lstatSync(path, { throwIfNoEntry: false }) === undefined ? null : readFileSync(path);
}

/** The passes of a list whose signature checks out, or null. Without a list and a signature there are none. */
function readPasses(workspace: string): { readonly passes: readonly ProgramPass[]; readonly list: Buffer | null; readonly signature: Buffer | null } | null {
  try {
    const paths = files(workspace), list = bytesOf(paths.list), signature = bytesOf(paths.signature);
    if (list === null && signature === null) return { passes: [], list, signature };
    if (list === null || signature === null) return null;
    const signed = z.object({ digestSha256: z.string(), signature: z.string() }).parse(JSON.parse(signature.toString("utf8"))), digest = sha256Hex(list);
    if (signed.digestSha256 !== digest) return null;
    assertKeysetComplete(workspace);
    if (!getPurposeKeyHistory(workspace, PURPOSE).some(pem => verifyWithKey(Buffer.from(digest, "hex"), pem, Buffer.from(signed.signature, "base64")))) return null;
    return { passes: listSchema.parse(JSON.parse(list.toString("utf8"))).passes, list, signature };
  } catch { return null; }
}

const isOver = (pass: ProgramPass, now: number): boolean => pass.endedTs !== null || pass.lastTs <= now;

/** A pass ends with the account of its maker, and when that person is no owner any more. Accounts that do not check out speak for nobody. */
function makerLeft(workspace: string, { madeById }: ProgramPass): boolean {
  if (madeById === undefined) return false;
  try { return activeUserRecord(workspace, madeById)?.roles.includes("OWNER") !== true; } catch { return true; }
}

function readUsed(workspace: string): Record<string, number> {
  try { return z.record(z.string(), z.number()).parse(JSON.parse(readFileSync(usedFile(workspace), "utf8"))); } catch { return {}; }
}

/** A note without a signature, at most once a minute. A pass works without it. */
function noteUse(workspace: string, sha256: string, now: number): void {
  const used = readUsed(workspace);
  if (now - (used[sha256] ?? 0) < 60_000) return;
  try { writeFileAtomic(usedFile(workspace), JSON.stringify({ ...used, [sha256]: now }), 0o600); } catch { /* Only a note. */ }
}

export function listPasses(workspace: string, now = Date.now()): ShownPass[] {
  const read = readPasses(workspace);
  if (read === null) throw refuse(409, "PASSES_UNCHECKED", UNCHECKED);
  const used = readUsed(workspace);
  return read.passes.map(pass => ({ name: pass.name, from: pass.from, madeBy: pass.madeBy, madeTs: pass.madeTs, lastTs: pass.lastTs,
    ended: isOver(pass, now) || makerLeft(workspace, pass), usedTs: used[pass.sha256] ?? null })).sort((a, b) => Number(a.ended) - Number(b.ended) || b.madeTs - a.madeTs);
}

/** An agent never gives itself a way in: not in a folder in agent mode, and not when an assistant started this program. */
function refuseAgents(workspace: string, env: NodeJS.ProcessEnv = process.env): void {
  if (agentMarker(env) !== null) throw refuse(403, "AGENT_REFUSED", "Another assistant started AMC here, and only an owner decides about passes. Do it yourself, in your own terminal. Nothing was changed.");
  if (getMode(workspace) === "agent") throw refuse(403, "AGENT_REFUSED", "This folder is in agent mode, so nobody decides about passes here. An owner can change that at a terminal: amc mode owner. Nothing was changed.");
  if (env.AMC_NO_SIGN === "1") throw refuse(403, "NO_SIGNING", "AMC signs nothing while AMC_NO_SIGN is set, and a pass needs a signature. Nothing was changed.");
}

/** Signs the changed list and puts it in place. Between the two reads nobody else may have changed it. */
async function change<T>(workspace: string, step: (passes: readonly ProgramPass[]) => { readonly passes: ProgramPass[]; readonly result: T }, assertOwner: () => void): Promise<T> {
  const read = readPasses(workspace);
  if (read === null) throw refuse(409, "PASSES_UNCHECKED", UNCHECKED);
  // Without accounts that check out nobody can say who left, so nothing is written down about it.
  const known = verifyUsersConfigSignature(workspace).valid;
  const { passes, result } = step(read.passes.map(pass => known && pass.endedTs === null && makerLeft(workspace, pass) ? { ...pass, endedTs: Date.now() } : pass)), list = Buffer.from(`${JSON.stringify({ kind: "amc-program-passes", v: 1, passes }, null, 2)}\n`, "utf8");
  const authority = capturePurposePublication(workspace, PURPOSE), digest = sha256Hex(list);
  const signed = await signWithPurposeKey(workspace, PURPOSE, Buffer.from(digest, "hex"), { beforeSign: assertOwner });
  const signature = Buffer.from(JSON.stringify({ digestSha256: digest, signature: signed.signature.toString("base64"), signedTs: Date.now(), signer: "auditor" }, null, 2), "utf8");
  withControlFileLock({ root: join(workspace, ".amc"), name: "program-passes", operation: () => {
    assertOwner();
    assertPurposePublicationCurrent(workspace, authority, signed);
    const now = readPasses(workspace), same = (a: Buffer | null, b: Buffer | null): boolean => a === null ? b === null : b !== null && a.equals(b);
    if (now === null || !same(now.list, read.list) || !same(now.signature, read.signature)) throw refuse(409, "PASSES_CHANGED", "Somebody changed the passes at the same time. Nothing was changed. Try again.");
    replaceSignedList(files(workspace), { list, signature, previousList: read.list });
  } });
  return result;
}

/** The address of a web page as a browser sends it, or a refusal. Over http only this computer. */
function pageAddress(written: string): string {
  const origin = written.includes("*") ? null : canonicalOrigin(written);
  if (origin === null) throw refuse(400, "PASS_ADDRESS", "Name each web page by its full address, without a path: http://localhost:5173. A star is not possible.");
  const { protocol, hostname } = new URL(origin);
  if (protocol === "http:" && !/^(?:localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) throw refuse(400, "PASS_ADDRESS", `${origin} is not on this computer, so its address has to begin with https.`);
  return origin;
}

export interface PassWish { readonly name: string; readonly days: number; readonly from: readonly string[] }

/** Makes a pass and answers it once. AMC keeps only its fingerprint. */
export async function makePass(workspace: string, wish: PassWish, actor: PassActor, assertOwner: () => void = () => undefined, now = Date.now()): Promise<{ readonly pass: string; readonly lastTs: number }> {
  refuseAgents(workspace);
  if (!NAME.test(wish.name)) throw refuse(400, "PASS_NAME", "A name has up to 40 small letters, digits and hyphens, for example report.");
  if (!Number.isInteger(wish.days) || wish.days < 1 || wish.days > MOST_DAYS) throw refuse(400, "PASS_DAYS", `A pass holds for 1 to ${MOST_DAYS} days.`);
  if (wish.from.length > 10) throw refuse(400, "PASS_ADDRESS", "A pass names up to 10 web pages.");
  const from = [...new Set(wish.from.map(pageAddress))];
  // The roles of a workspace come from its signed accounts. Without them AMC would refuse the pass at the door.
  if (!verifyUsersConfigSignature(workspace).valid) throw refuse(409, "ACCOUNT_NEEDED", "This folder has no owner's account that AMC can check. Type amc account to make one, then make the pass.");
  const pass = `amc_pass_${randomBytes(32).toString("base64url")}`, lastTs = now + wish.days * DAY;
  await change(workspace, passes => {
    if (passes.some(one => one.name === wish.name && !isOver(one, now))) throw refuse(409, "PASS_NAME_TAKEN", `There is a pass with the name ${wish.name} already. End it first, or choose another name.`);
    // Passes that ended long ago leave the list. The signed record keeps who made and ended them.
    const recent = passes.filter(one => (one.endedTs ?? one.lastTs) > now - MOST_DAYS * DAY), works = recent.filter(one => !isOver(one, now)).length;
    if (works >= MOST) throw refuse(409, "PASSES_FULL", `This folder has ${MOST} passes that still work. End one first: amc pass end`);
    // A full list lets go of the passes that ended first.
    const kept = [...recent].sort((a, b) => Number(isOver(b, now)) - Number(isOver(a, now)) || (a.endedTs ?? a.lastTs) - (b.endedTs ?? b.lastTs)).slice(Math.max(0, recent.length - MOST + 1));
    return { passes: [...kept, { name: wish.name, sha256: sha256Hex(pass), from, madeBy: actor.username, ...(actor.user === undefined ? {} : { madeById: actor.user }), madeTs: now, lastTs, endedTs: null }], result: null };
  }, assertOwner);
  try { await record(workspace, "PROGRAM_PASS_MADE", { ...actor, name: wish.name, from, lastTs }); }
  catch (error) { await endPass(workspace, wish.name, actor, assertOwner).catch(() => undefined); throw error; } // No pass without its record.
  return { pass, lastTs };
}

export async function endPass(workspace: string, name: string, actor: PassActor, assertOwner: () => void = () => undefined, now = Date.now()): Promise<void> {
  refuseAgents(workspace);
  await change(workspace, passes => {
    if (!passes.some(one => one.name === name && !isOver(one, now))) throw refuse(404, "PASS_UNKNOWN", "AMC has no pass with this name that still works. See them with: amc pass list");
    return { passes: passes.map(one => one.name === name && !isOver(one, now) ? { ...one, endedTs: now } : one), result: null };
  }, assertOwner);
  try { await record(workspace, "PROGRAM_PASS_ENDED", { ...actor, name }); }
  catch { throw refuse(409, "PASS_ENDED_UNRECORDED", `The pass ${name} has ended, and no program can use it any more. AMC could not write that into the record.`); }
}

async function record(workspace: string, auditType: string, payload: Record<string, unknown>): Promise<void> {
  await writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload });
}

/** Every address that a pass opens. Nothing else, however harmless: chats, settings, files, exports and the vault stay closed. */
const ID = "[A-Za-z0-9_-]{1,200}";
export const PASS_READS: readonly string[] = ["score/status", "score/latest", "score/history", "score/runs", "score/compare", `score/run/${ID}`, `score/report/${ID}`,
  "evidence/status", "evidence/records", `evidence/records/${ID}`, `evidence/records/${ID}/check`, "runtime/now"];
const reads = new RegExp(`^/api/v1/(?:${PASS_READS.join("|")})$`);
export const passMayRead = (method: string, pathname: string): boolean => (method === "GET" || method === "HEAD") && reads.test(pathname);

/** True when a pass that still works names this web page. */
export function passNamesPage(workspace: string, origin: string, now = Date.now()): boolean {
  return readPasses(workspace)?.passes.some(pass => !isOver(pass, now) && pass.from.includes(origin) && !makerLeft(workspace, pass)) ?? false;
}

/** What could speak for somebody else. A pass comes alone. */
const OTHER_CARRIERS = ["cookie", "authorization", "x-api-key", "x-goog-api-key", "api-key", "x-amc-lease", "x-amc-agent-token", "x-amc-admin-token"];
export type PassAtDoor = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly status: 401 | 403; readonly code: string; readonly error: string };

/** Judges one request that carries a pass. Call it again before an answer that took long: a pass can end meanwhile. */
export function passAtDoor(request: { readonly workspace: string; readonly method: string; readonly pathname: string; readonly headers: IncomingHttpHeaders }, now = Date.now()): PassAtDoor {
  const { workspace, headers } = request, no = (status: 401 | 403, code: string, error: string): PassAtDoor => ({ ok: false, status, code, error });
  if (OTHER_CARRIERS.some(name => headers[name] !== undefined)) return no(403, "PASS_ALONE", "Send the pass alone, without a cookie and without another key or pass.");
  if (request.method !== "GET" && request.method !== "HEAD") return no(403, "PASS_READS_ONLY", "This pass can only read.");
  const read = readPasses(workspace);
  if (read === null) return no(403, "PASSES_UNCHECKED", UNCHECKED);
  const sent = headers[PASS_HEADER], sha256 = typeof sent === "string" && SECRET.test(sent) ? sha256Hex(sent) : null;
  const pass = sha256 === null ? undefined : read.passes.find(one => one.sha256 === sha256);
  if (pass === undefined) return no(401, "PASS_UNKNOWN", "AMC does not know this pass.");
  if (isOver(pass, now) || makerLeft(workspace, pass)) return no(401, "PASS_ENDED", "This pass has ended. The owner can make a new one in AMC under Connections.");
  // A browser says where a page comes from. Without `Origin` it is a page of AMC itself or an address that was opened, and neither uses a pass.
  const page = headers.origin, site = headers["sec-fetch-site"];
  if (page === undefined ? site !== undefined : !pass.from.includes(page)) return no(403, "PASS_PAGE", "This pass does not name the web page that uses it. The owner can make one that does.");
  if (!passMayRead(request.method, request.pathname)) return no(403, "PASS_CLOSED", "This pass does not open this address. docs/PROGRAM_PASS.md lists the addresses that it opens.");
  noteUse(workspace, pass.sha256, now);
  return { ok: true, name: pass.name };
}
