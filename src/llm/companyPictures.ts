/**
 * One picture from OpenAI, for a person who pressed a button and saw the price. The model, the sizes and the prices stand on
 * developers.openai.com/api/docs/guides/image-generation, read on 2026-12-25. The request leaves by the same way as every
 * other request to a company (`askCompany`), so the organisation's rules, the rules of the folder and the emergency stop come
 * first. Before it goes out, a signed row says who asked for what; without that row nothing goes out. The words and the
 * picture itself stay out of the record: it holds their fingerprints. AMC keeps no copy of the picture.
 */
import { z } from "zod";
import { evaluateBudgetStatus } from "../budgets/budgets.js";
import { assertManagedDirectModel } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { getMode } from "../mode/mode.js";
import { noWayOut } from "../net/networkFailure.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { assertMonthHas } from "../studio/personMonth.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { connectFailureCode } from "../utils/connectFailure.js";
import { sha256Hex } from "../utils/hash.js";
import { readBoundedResponseText } from "../utils/readBoundedResponseText.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { aiCompany } from "./aiCompanies.js";
import { assertRulesHere, notAllowed } from "./companyKeys.js";
import { askCompany, BrokenKeyError, keyValue, type PlacedKey } from "./companyRequest.js";
import { hostOf, ownPlace } from "./workspaceAis.js";

const COMPANY = "openai", MODEL = "gpt-image-2.6-flare", PATH = "/v1/images/generations";
const SIZES = { square: "1024x1024", wide: "1536x1024", tall: "1024x1536" } as const;
const QUALITIES = { quick: "low", fine: "high" } as const;
/** Dollars for one picture, without the few words. */
const PRICES = { quick: { square: 0.025, wide: 0.02, tall: 0.02 }, fine: { square: 0.053, wide: 0.041, tall: 0.041 } } as const;
const USD_FOR_A_MILLION = { words: 5, picture: 30 };
const TIME_LIMIT_MS = 180_000, MOST_BYTES = 40 * 1024 * 1024;

/** `agentId`: the agent of the open chat. Its limits count. */
export const pictureWish = z.strictObject({ agentId: z.string().max(128).regex(/^[a-z0-9][a-z0-9_-]*$/), words: z.string().trim().min(1).max(4000), shape: z.enum(["square", "wide", "tall"]), quality: z.enum(["quick", "fine"]) });
export type PictureWish = z.infer<typeof pictureWish>;
export interface MadePicture {
  /** A JPEG as base64. */
  readonly data: string; readonly sha256: string; readonly width: number; readonly height: number;
  /** In dollars, from the numbers of OpenAI; null when it gave none. */
  readonly usd: number | null;
  /** The row of the record; null when the picture is there and AMC could not write its last row. */
  readonly record: string | null;
}

export class PictureRefused extends Error {
  constructor(readonly status: 403 | 409 | 422 | 502, readonly code: string, message: string) { super(message); }
}

const usage = z.object({ input_tokens: z.number().int().min(0).max(1e7), output_tokens: z.number().int().min(0).max(1e7) });
const answered = z.object({ data: z.array(z.object({ b64_json: z.string().min(100).regex(/^[A-Za-z0-9+/]+={0,2}$/) })).length(1), usage: usage.nullish().catch(null) });
const problem = z.object({ error: z.object({ code: z.string().nullish() }) });
const NOTHING = "Nothing was sent.";

function assertMayMake(workspace: string, agentId: string, url: string): void {
  if (getMode(workspace) === "agent") throw new PictureRefused(403, "PICTURE_OWNER_ONLY", `AMC works for an agent here, and only a person can ask for a picture. ${NOTHING}`);
  if (!ordinaryWorkspace(workspace)) throw new PictureRefused(403, "PICTURE_BLOCKED", `This is a regulated project, and its rules do not name pictures. ${NOTHING}`);
  assertManagedDirectModel(loadManagedState(), { providerId: COMPANY, model: MODEL, url });
  const limits = evaluateBudgetStatus(workspace, agentId);
  if (!limits.budgetConfigValid) throw new PictureRefused(409, "PICTURE_LIMITS", `AMC cannot check the limits of this folder. Type amc budgets verify in the terminal. ${NOTHING}`);
  if (limits.nativeAdmissionPolicy.costLimit !== "disabled") throw new PictureRefused(409, "PICTURE_LIMITS", `The limits here count dollars, and AMC cannot count a picture toward them yet. ${NOTHING}`);
  if (!limits.ok) throw new PictureRefused(409, "PICTURE_LIMITS", `The limits of this folder are reached for now. ${NOTHING}`);
}

/** What a refusal of OpenAI means for the person. Its own text stays out: it can repeat the request. */
async function refusalOf(response: Response): Promise<PictureRefused> {
  const { status } = response, text = await readBoundedResponseText(response, 65_536, { missing: "", overflow: "" }).catch(() => "");
  let code = "";
  try { code = problem.parse(JSON.parse(text)).error.code ?? ""; } catch { /* then the status alone counts */ }
  if (code === "moderation_blocked") return new PictureRefused(422, "PICTURE_WORDS", "OpenAI does not make this picture because of its rules. Describe another one.");
  if (status === 401) return new PictureRefused(422, "PICTURE_KEY", "OpenAI did not accept your key. Look at it under Connections.");
  if (status === 403) return new PictureRefused(422, "PICTURE_KEY", "OpenAI does not let this key make pictures. Some accounts have to be verified first: look at Organization in your OpenAI account.");
  if (code === "insufficient_quota" || code === "billing_hard_limit_reached") return new PictureRefused(422, "PICTURE_MONEY", "Your OpenAI account has no money left for this. Add some there, then try again.");
  if (status === 429) return new PictureRefused(502, "PICTURE_LATER", "OpenAI has too many requests from your account right now. Wait a minute, then try again.");
  if (status === 404) return new PictureRefused(502, "PICTURE_GONE", "OpenAI no longer offers the AI that AMC uses for pictures. A newer AMC may know another one.");
  return new PictureRefused(502, "PICTURE_FAILED", `OpenAI could not make the picture (its answer was ${status}). Try again in a few minutes.`);
}

const isJpeg = (bytes: Buffer): boolean => bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/** Only OpenAI itself makes a picture here. Throws where an owner named another address, or where AMC cannot tell. */
export function assertPicturesGoTo(workspace: string): void {
  let own: ReturnType<typeof ownPlace>;
  try { own = ownPlace(workspace, COMPANY); } catch (error) { const rule = notAllowed(error, aiCompany(COMPANY).name); throw rule === null ? error : new PictureRefused(409, rule.code, rule.words); }
  if (own !== null) throw new PictureRefused(409, "PICTURE_ADDRESS", `Questions for OpenAI go to ${hostOf(own)} in this workspace, and AMC cannot ask for a picture there yet. ${NOTHING}`);
}

/** `by`: the person who is signed in. Throws PictureRefused with a sentence for the person. */
export async function makePicture(workspace: string, by: string, placed: PlacedKey, { agentId, words, shape, quality }: PictureWish): Promise<MadePicture> {
  const { name } = aiCompany(COMPANY), url = `${placed.place.baseUrl}${PATH}`, key = keyValue(placed) ?? "", size = SIZES[shape], [width = 0, height = 0] = size.split("x").map(Number);
  let intended: string | null = null;
  const row = (auditType: string, more: Record<string, unknown>): string => appendOpsAuditEvent({ workspace, auditType, subjectId: by,
    payload: { by, agentId, provider: COMPANY, model: MODEL, size, quality: QUALITIES[quality], wordsSha256: sha256Hex(words), ...more } }).eventId;
  try {
    assertPicturesGoTo(workspace);
    assertRulesHere(workspace, name);
    assertMayMake(workspace, agentId, url);
    assertMonthHas(workspace, browserPerson(by), COMPANY, PRICES[quality][shape]);
    if (!/^[!-~]+$/.test(key)) throw new BrokenKeyError();
    intended = row("PICTURE_INTENDED", { estimatedUsd: PRICES[quality][shape] });
    const response = await askCompany(workspace, COMPANY, url, { method: "POST", signal: AbortSignal.timeout(TIME_LIMIT_MS),
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: MODEL, prompt: words, n: 1, size, quality: QUALITIES[quality], output_format: "jpeg" }) });
    if (!response.ok) throw await refusalOf(response);
    const strange = new PictureRefused(502, "PICTURE_FAILED", "OpenAI answered in a form that AMC does not know, so there is no picture. OpenAI may still charge for it.");
    let read: z.infer<typeof answered>;
    try { read = answered.parse(JSON.parse(await readBoundedResponseText(response, MOST_BYTES, { missing: "", overflow: "" }))); } catch { throw strange; }
    const bytes = Buffer.from(read.data[0]!.b64_json, "base64");
    if (!isJpeg(bytes)) throw strange;
    const usd = read.usage ? (read.usage.input_tokens * USD_FOR_A_MILLION.words + read.usage.output_tokens * USD_FOR_A_MILLION.picture) / 1e6 : null, sha256 = sha256Hex(bytes);
    let record: string | null = null;
    try { record = row("PICTURE_MADE", { intendedEventId: intended, pictureSha256: sha256, bytes: bytes.length, usd }); } catch { /* The picture is there and paid. The first row names the person, and the page says that this one is missing. */ }
    return { data: bytes.toString("base64"), sha256, width, height, usd, record };
  } catch (error) {
    const rule = notAllowed(error, name), way = noWayOut(error);
    // The person's limit for a month counts a picture that may be paid, so the reason says when nothing went out.
    const reason = error instanceof PictureRefused ? error.code : rule?.code ?? (way === null && connectFailureCode(error) === undefined ? "NO_ANSWER" : "NOT_SENT");
    if (intended !== null) try { row("PICTURE_NOT_MADE", { intendedEventId: intended, reason }); } catch { /* the first row stands */ }
    if (error instanceof PictureRefused) throw error;
    if (error instanceof BrokenKeyError) throw new PictureRefused(422, "PICTURE_KEY", error.message);
    if (rule !== null) throw new PictureRefused(403, rule.code, rule.words);
    if (way !== null) throw new PictureRefused(502, "PICTURE_FAILED", way);
    if (error instanceof NativeTaskServiceError) throw new PictureRefused(409, "PICTURE_LIMITS", error.code === "NATIVE_MONTH_UNCOUNTED"
      ? `AMC could not count what you used this month, so it cannot hold your limit. Take the limit away in Settings to go on. ${NOTHING}` : `${error.message} ${NOTHING}`);
    if (intended === null) throw new PictureRefused(409, "PICTURE_NO_RECORD", `AMC could not check its rules or write its record here. ${NOTHING}`);
    // The error's own text stays out: a network error can quote the request.
    throw new PictureRefused(502, "PICTURE_FAILED", `No answer came from OpenAI. Check your internet connection. ${reason === "NOT_SENT" ? NOTHING : "OpenAI may still charge for the picture."}`);
  }
}
