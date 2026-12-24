/**
 * The requests AMC makes to an AI company besides the chats: its list of models, one question that shows whether it
 * accepts a key, what is left on a key, and the swap that ends a sign-in with OpenRouter. Model servers on this computer are asked for their list
 * the same way. The organisation's rules, the workspace's rules and the stop switch come first. The address is fixed. A
 * key travels in a header, never in the address, and no error carries what the company answered: an answer can repeat the
 * request.
 */
import { z } from "zod";
import { assertManagedDirectModel } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { assertWayOut, wayOutFailure } from "../net/networkFailure.js";
import { checkEgress } from "../residency/checkEgress.js";
import { readBoundedResponseText } from "../utils/readBoundedResponseText.js";
import { containsCredential } from "./adapter/credentialGuard.js";
import { chatModels, companyListFor, keepEnds, ONE_LOCAL_MODEL, readListPage, type CompanyList, type CompanyModel, type ListPage } from "./companyModels.js";
import { rememberAbilities, rememberOne } from "./modelAbilities.js";
import { nativeRouteDefaults } from "./nativeRouteDefaults.js";
import { studioProxyProblem } from "../studio/firmProxy.js";
import { OLLAMA_DEFAULT_BASE_URL } from "./providers/ollamaContract.js";

export const modelId = z.string().min(1).max(512).refine(value => !/[\s\u0000-\u001f\u007f]/u.test(value));
/** A model's name as a person may read it. */
const shown = z.string().max(200).refine(value => !/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/u.test(value));
const MAX_RESPONSE_BYTES = 1_048_576;
/** One model of Ollama comes with the names of all its parts. */
const MAX_ONE_MODEL_BYTES = 8_388_608;
const MAX_PAGES = 10;
/** For all pages of one list together. */
const TIME_LIMIT_MS = 10_000;
/** For one question to a program on this computer, while a person waits for a box to open. */
const LOCAL_LIMIT_MS = 2000;

/** What a company answered instead of a list. Its text stays out: it can repeat the request. */
export class CompanyAnswerError extends Error {
  constructor(readonly status: number) { super(`Model enumeration failed: HTTP ${status}`); }
}

/** One word of visible characters, which a header can carry. */
const KEY_WORD = /^[!-~]+$/;

/** A key that no company gave out like this. AMC says so itself: the error of the network code would repeat the whole header, and the key with it. */
export class BrokenKeyError extends Error {
  constructor() {
    super("This is not a whole key. A key is one long word without spaces or line breaks. Nothing was sent. Copy the key again from the company that gave it to you.");
  }
}

interface CompanyRequest {
  readonly workspace: string; readonly providerId: string; readonly origin: string; readonly list: CompanyList;
  /** Null for a model server on this computer. */
  readonly key: string | null; readonly signal: AbortSignal;
}

/** The proxy of a firm that this program cannot use, or was started without. */
export class ProxyUnusable extends Error {}

/** Throws when a rule or the stop switch forbids this address, or when the question would go around the proxy of a firm. */
export function assertMayAsk(workspace: string, providerId: string, url: string): void {
  assertManagedDirectModel(loadManagedState(), { providerId, model: null, url, listing: true }); // HP-22
  checkEgress({ workspace, channel: "provider", url, providerId });
  const around = studioProxyProblem(workspace, process.env, providerId);
  if (around !== null) throw new ProxyUnusable(around);
}

/** The one way out: nothing is sent where `assertMayAsk` throws, and no answer can send AMC to another address. */
export async function askCompany(workspace: string, providerId: string, url: string, init: RequestInit): Promise<Response> {
  assertMayAsk(workspace, providerId, url);
  assertWayOut(url);
  return fetch(url, { ...init, redirect: "error" }).catch(wayOutFailure(url));
}

async function ask({ workspace, providerId, origin, list, key, signal }: CompanyRequest, path: string, query: Readonly<Record<string, string>>): Promise<Response> {
  if (key !== null && !KEY_WORD.test(key)) throw new BrokenKeyError();
  const asked = new URLSearchParams(query).toString();
  return askCompany(workspace, providerId, `${origin}${path}${asked === "" ? "" : `?${asked}`}`,
    { method: "GET", headers: { accept: "application/json", ...(key === null ? {} : list.headers(key)) }, signal });
}

/** Read an untrusted answer without letting an unexpectedly large one fill the memory. */
async function readPage(response: Response, list: CompanyList, seen: number): Promise<ListPage> {
  const invalid = "invalid model enumeration response", overflow = "model enumeration response exceeds byte limit";
  try {
    return readListPage(list, JSON.parse(await readBoundedResponseText(response, MAX_RESPONSE_BYTES, { missing: invalid, overflow })), seen);
  } catch (error) { throw new Error(error instanceof Error && error.message === overflow ? overflow : invalid); }
}

/** Page after page until the company says it was the last. A last page here that names a next one means: there is more. */
export async function* listPages(request: CompanyRequest): AsyncGenerator<ListPage> {
  let more: ListPage["next"] = {}, seen = 0;
  for (let page = 0; page < MAX_PAGES && more !== null; page++) {
    const response = await ask(request, request.list.path, { ...request.list.query, ...more });
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* the fixed status error does not expose remote contents */ }
      throw new CompanyAnswerError(response.status);
    }
    const answer = await readPage(response, request.list, seen);
    seen += answer.rows.length;
    more = answer.next;
    yield answer;
  }
}

/** `signal` may end it earlier; the time limit always holds. */
export const within = (signal: AbortSignal | undefined): AbortSignal =>
  signal === undefined ? AbortSignal.timeout(TIME_LIMIT_MS) : AbortSignal.any([signal, AbortSignal.timeout(TIME_LIMIT_MS)]);

export interface CompanyModels {
  readonly models: readonly CompanyModel[];
  /** The model to pick when the person chose nothing; null when the list holds none that AMC would pick for them. */
  readonly suggested: string | null;
  /** False when the company has more models than AMC read. */
  readonly complete: boolean;
}

/** The one web address AMC uses for this company, or for this model server on this computer. */
export function companyOrigin(providerId: string): string | null {
  const base = providerId === "ollama" ? OLLAMA_DEFAULT_BASE_URL : nativeRouteDefaults(providerId)?.defaultBaseUrl;
  return base == null ? null : new URL(base).origin;
}

/** Everything `ask` needs, at the company's own address; null: AMC knows no list for it. */
function fixedRequest(workspace: string, providerId: string, key: string | null): CompanyRequest | null {
  const list = companyListFor(providerId), origin = companyOrigin(providerId);
  return list === null || origin === null ? null : { workspace, providerId, origin, list, key, signal: within(undefined) };
}

/**
 * The models a person can chat with, of those whose name AMC takes (`usable`); null: AMC knows no list for this company.
 * When a later page fails, what was read so far is given, marked as not complete.
 */
export async function listCompanyModels(workspace: string, providerId: string, key: string | null, usable: (id: string) => boolean): Promise<CompanyModels | null> {
  const request = fixedRequest(workspace, providerId, key);
  if (request === null) return null;
  const listed = new Map<string, ListPage["rows"][number]["row"]>();
  let complete = false;
  try {
    for await (const page of listPages(request)) {
      for (const { id, row } of page.rows) {
        const name = modelId.safeParse(id);
        if (name.success && usable(name.data) && !containsCredential(name.data, key) && !listed.has(name.data)) listed.set(name.data, row);
      }
      complete = page.next === null;
    }
  } catch (error) { if (listed.size === 0) throw error; }
  const { models, suggested, abilities } = chatModels(request.list, [...listed].map(([id, row]) => ({ id, row })));
  rememberAbilities(providerId, abilities);
  keepEnds(providerId, models);
  return { models: models.map((model) => containsCredential(model.name, key) || !shown.safeParse(model.name).success ? { ...model, name: model.id } : model), suggested, complete };
}

/**
 * Asks a model server on this computer which levels of thinking this model takes, and keeps the answer. Only Ollama and
 * llama.cpp say it. Without an answer nothing is known, and a person can try the usual levels.
 */
export async function learnLocalModel(workspace: string, providerId: string, model: string | null): Promise<void> {
  const one = Object.hasOwn(ONE_LOCAL_MODEL, providerId) ? ONE_LOCAL_MODEL[providerId]! : null, origin = companyOrigin(providerId);
  if (one === null || origin === null || !modelId.safeParse(model).success) return;
  try {
    const response = await askCompany(workspace, providerId, `${origin}${one.path}`, { signal: AbortSignal.timeout(LOCAL_LIMIT_MS), headers: { accept: "application/json", "content-type": "application/json" },
      ...(one.body === undefined ? {} : { method: "POST", body: JSON.stringify(one.body(model!)) }) });
    if (!response.ok) return void await response.body?.cancel();
    const answer = JSON.parse(await readBoundedResponseText(response, MAX_ONE_MODEL_BYTES, { missing: "", overflow: "" })) as unknown;
    const said = one.says(z.record(z.string(), z.unknown()).parse(answer));
    if (said !== null) rememberOne(providerId, model!, said);
  } catch { /* the server is away, or a rule forbids the question: the chat itself says so */ }
}

/** What the company answers to one question with this key: the status, and for a 400 its text, which names the cause. Null: AMC knows no such question. */
export async function askWithKey(workspace: string, providerId: string, key: string): Promise<{ readonly status: number; readonly says: string } | null> {
  const request = fixedRequest(workspace, providerId, key);
  if (request === null) return null;
  const response = await ask(request, request.list.checkPath ?? request.list.path, {});
  const says = response.status === 400 ? await readBoundedResponseText(response, 65_536, { missing: "", overflow: "" }).catch(() => "") : "";
  if (response.status !== 400) try { await response.body?.cancel(); } catch { /* only the status counts */ }
  return { status: response.status, says };
}

/** One question at a fixed path of the company, with this key. Its answer is null unless it is a small piece of JSON. */
export async function askPath(workspace: string, providerId: string, key: string, path: string): Promise<{ readonly status: number; readonly answer: unknown }> {
  const request = fixedRequest(workspace, providerId, key);
  if (request === null) throw new Error("AMC knows no address for this company.");
  const response = await ask(request, path, {});
  const text = await readBoundedResponseText(response, 65_536, { missing: "", overflow: "" }).catch(() => "");
  try { return { status: response.status, answer: JSON.parse(text) as unknown }; } catch { return { status: response.status, answer: null }; }
}
