import { AI_COMPANIES } from "../../../src/llm/aiCompanies.js";
import { MODELS } from "./models.js";

/**
 * The route POST /api/v1/a4/connections/keys with made-up companies: the forms of src/a4/keyRouter.ts, and no request to
 * anybody. A made-up key that ends in "good" is accepted, one that ends in "bad" is refused.
 */
type Body = { action: string; provider?: string; key?: string; confirmed?: boolean; limitUsd?: number; days?: number };
export interface KeyStore {
  /** The companies whose key is saved. */
  saved: string[];
  /** The place for keys is locked. */
  locked: boolean;
  /** What a test says about a saved key: refused, or AMC does not reach the company. */
  refused: string[];
  away: string[];
  /** The model servers that answer on this computer. */
  running: string[];
  /** How the sign-in with OpenRouter stands, and how many questions for the status are left until it ends. */
  signIn: { state: "waiting" | "connected" | "denied" | "expired" | "failed"; asks: number; ends: "connected" | "denied" | "expired" | "failed" } | null;
  /** The sign-in with a ChatGPT plan, with the same two numbers. null: an AMC that does not have it. */
  plan: { state: PlanState; asks: number; ends: PlanState } | null;
  /** The fields of each request, without the key itself. */
  asked: Omit<Body, "key">[];
}
type PlanState = "disconnected" | "waiting" | "connected" | "denied" | "expired" | "failed" | "unavailable";
const UNTESTED = ["together", "fireworks"];
export const MODEL_SERVERS: Record<string, string> = { ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", llamacpp: "llama.cpp" };
const PORTS: Record<string, number> = { ollama: 11434, lmstudio: 1234, vllm: 8000, llamacpp: 9931 };
const FIELDS: Record<string, string[]> = { status: ["agent"], left: ["provider"], save: ["provider", "key", "confirmed"], test: ["provider"], models: ["provider"], programs: [], remove: ["provider", "confirmed"],
  begin: ["provider", "limitUsd", "days", "confirmed"] };
const ENDED = { connected: "OpenRouter accepts this key.", denied: "You said no on OpenRouter's page, so nothing was connected.",
  expired: "The time for the sign-in with OpenRouter is over.", failed: "OpenRouter gave no key to AMC." };
const LOCKED = "AMC's key store is closed, because AMC was started without its passphrase. Stop AMC and start it again with: amc up";

/** A made-up key of a company. The stand-in for the company accepts it when it ends in "good". */
export const madeUp = (company: string, end: "good" | "bad"): string => `${AI_COMPANIES.find(({ id }) => id === company)?.keyStarts ?? "made-"}${"up-".repeat(5)}${end}`;

export const keyStore = (patch: Partial<KeyStore> = {}): KeyStore => ({ saved: [], locked: false, refused: [], away: [], running: [], signIn: null, plan: { state: "disconnected", asks: 2, ends: "connected" }, asked: [], ...patch });

const ok = (data: unknown): [number, unknown] => [200, { ok: true, data }];
const no = (status: number, code: string, words: string): [number, unknown] => [status, { ok: false, error: `${code}: ${words}`, code }];
/** The AIs that a company or a program names. */
const listOf = (id: string) => MODELS[id] ?? (MODEL_SERVERS[id] ? [{ id: `${id}-chat`, name: `${MODEL_SERVERS[id]} Chat`, pictures: false, leaves: false, maxOutput: 4096 }] : []);
const nameOf = (id: string) => MODEL_SERVERS[id] ?? AI_COMPANIES.find((company) => company.id === id)?.name ?? id;

function status(store: KeyStore) {
  if (store.signIn?.state === "waiting" && (store.signIn.asks -= 1) <= 0) {
    store.signIn.state = store.signIn.ends;
    if (store.signIn.ends === "connected") store.saved.push("openrouter");
  }
  const { signIn } = store;
  const about = signIn && { signIn: signIn.state === "waiting" ? { state: "waiting", expiresAt: Date.now() + 600_000 } : { state: signIn.state, reason: ENDED[signIn.state] } };
  return { search: { address: "", company: null, problem: null, words: "" }, ...(store.locked ? { store: "locked", reason: LOCKED } : { store: "open" }), companies: AI_COMPANIES.map((company) => ({
    ...company, saved: store.locked ? null : store.saved.includes(company.id), from: null, canList: !UNTESTED.includes(company.id), ...(company.id === "openrouter" && about) })) };
}

function test(store: KeyStore, id: string) {
  if (store.away.includes(id)) return { test: "not-tested", reason: `AMC could not reach ${nameOf(id)}, so the key is not tested yet. Check your internet connection, then test the key again.` };
  if (store.refused.includes(id)) return { test: "refused", reason: `${nameOf(id)} did not accept this key. Copy it again from your ${nameOf(id)} account, or make a new one.` };
  if (UNTESTED.includes(id)) return { test: "not-tested", reason: `AMC has no test for a key from ${nameOf(id)}. Your first chat shows whether the key works.` };
  return { test: "accepted", reason: `${nameOf(id)} accepts this key.` };
}

function save(store: KeyStore, id: string, key: string): [number, unknown] {
  const other = AI_COMPANIES.find(({ keyStarts }) => keyStarts !== null && key.startsWith(keyStarts));
  if (!/^[!-~]{8,4096}$/.test(key.trim())) return no(400, "A4_KEY_FORM", `This is not a whole key. Copy it again from your ${nameOf(id)} account. Nothing was sent and nothing was saved.`);
  if (other && other.id !== id) return no(422, "A4_KEY_OTHER_COMPANY", `This looks like a key from ${other.name}, not from ${nameOf(id)}. Nothing was sent and nothing was saved.`);
  if (key.trim().endsWith("bad")) return no(422, "A4_KEY_REFUSED", `${nameOf(id)} did not accept this key. Copy it again from your ${nameOf(id)} account, or make a new one. Nothing was saved.`);
  store.refused = store.refused.filter((company) => company !== id);
  if (!store.saved.includes(id)) store.saved.push(id);
  return ok({ saved: true, ...test(store, id) });
}

function models(store: KeyStore, id: string): [number, unknown] {
  if (MODEL_SERVERS[id] && !store.running.includes(id)) {
    return no(409, "A4_MODELS_UNAVAILABLE", `${nameOf(id)} does not answer on this computer at http://127.0.0.1:${PORTS[id]}. Start it and try again, or type the name of the model.`);
  }
  if (!MODEL_SERVERS[id] && !store.saved.includes(id)) return no(409, "A4_KEY_MISSING", `No key from ${nameOf(id)} is saved yet. Paste one first.`);
  if (UNTESTED.includes(id)) return no(409, "A4_MODELS_UNAVAILABLE", `AMC has no list of models for ${nameOf(id)}. Type the name of the model as ${nameOf(id)} writes it.`);
  const listed = listOf(id);
  return ok({ models: listed, suggested: listed[0]?.id ?? null, complete: true });
}

/** POST /api/v1/a4/connections/chatgpt: the forms of src/a4/chatgptRouter.ts, and no request to OpenAI. */
export function answerPlan(store: KeyStore, { action, keep }: Body & { keep?: boolean }, role: string): [number, unknown] {
  store.asked.push({ action: `plan-${action}`, ...(keep !== undefined && { keep }) });
  if (!store.plan) return no(404, "NOT_FOUND", "This AMC has no such route.");
  if (!["OWNER", "FIRST"].includes(role)) return no(403, "A4_LOCAL_OWNER_ONLY", "Open Studio directly on this computer and sign in as the workspace owner.");
  const { plan } = store;
  if (action === "disconnect") plan.state = "disconnected";
  if (action === "begin" || action === "different") {
    Object.assign(plan, { state: "waiting" });
    return ok({ state: "waiting", authorizeUrl: "https://auth.openai.com/api/accounts/authorize?state=made-up" });
  }
  if (action === "status" && plan.state === "waiting" && (plan.asks -= 1) <= 0) plan.state = plan.ends;
  if (plan.state !== "connected") return ok({ state: plan.state });
  return ok({ state: "connected", expiresAt: Date.now() + 3_600_000, renews: true, ...(action === "models" && { models: MODELS.chatgpt!.map(({ id, name }) => ({ id, name })) }) });
}

/** A key that is there is replaced only when the person says so. The first person on a computer, who has no account, may not do it. */
const replaces = (store: KeyStore, id: string, { confirmed }: Body, account: boolean): [number, unknown] | null => (!store.saved.includes(id) ? null
  : !account ? no(403, "ACCOUNT_NEEDED", `A key from ${nameOf(id)} is saved already. To replace it, make an account.`)
  : confirmed ? null : no(409, "A4_KEY_REPLACE", `A key from ${nameOf(id)} is saved. Replace it?`));

/** [status, body] for one request, as the real route gives them. */
export function answerKeys(store: KeyStore, body: Body, role: string): [number, unknown] {
  const { key, ...asked } = body;
  store.asked.push(asked);
  if (!["OWNER", "FIRST", ...(["models", "programs"].includes(body.action) ? ["OPERATOR"] : [])].includes(role)) return no(403, "A4_LOCAL_OWNER_ONLY", "Open Studio directly on this computer and sign in as the workspace owner.");
  const fields = FIELDS[body.action];
  if (!fields || Object.keys(body).some((field) => field !== "action" && !fields.includes(field))) return no(400, "A4_INVALID_REQUEST", "The request has a wrong form.");
  if (body.action === "status") return ok(status(store));
  if (body.action === "left") return ok({ provider: body.provider, name: nameOf(body.provider!), known: true, words: "The limit of this key leaves $7.50 of $10.00 each month.",
    page: AI_COMPANIES.find(({ id }) => id === body.provider)!.usagePage, askedAt: new Date().toISOString() });
  if (body.action === "programs") return ok({ programs: Object.keys(MODEL_SERVERS).map((provider) => ({ provider, models: store.running.includes(provider) ? listOf(provider) : null, suggested: listOf(provider)[0]?.id ?? null })) });
  const id = body.provider ?? "";
  if (store.locked && !MODEL_SERVERS[id]) return no(423, "A4_KEY_STORE_LOCKED", LOCKED);
  const kept = ["save", "begin"].includes(body.action) && replaces(store, id, body, role === "OWNER");
  if (kept) return kept;
  if (body.action === "save") return save(store, id, key ?? "");
  if (body.action === "models") return models(store, id);
  if (body.action === "remove") { store.saved = store.saved.filter((company) => company !== id); return ok({ saved: false }); }
  if (body.action === "begin") {
    store.signIn = { state: "waiting", asks: 2, ends: store.signIn?.ends ?? "connected" };
    return ok({ open: "https://openrouter.ai/auth?state=made-up", expiresAt: Date.now() + 600_000, says: "Approve a key for AMC on OpenRouter's page." });
  }
  return store.saved.includes(id) ? ok(test(store, id)) : no(409, "A4_KEY_MISSING", `No key from ${nameOf(id)} is saved yet. Paste one first.`);
}
