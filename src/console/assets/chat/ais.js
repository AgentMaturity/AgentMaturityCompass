// The AIs that can answer, as a person sees them: a name, where the words go, and the choice that this browser remembers.
// An AI is { provider, model, name, leaves, pictures, reads? }. `provider` is AMC's id for a company or a program. `leaves` is
// true when a program on this computer sends the words on into its cloud, false when it does not, null when nobody knows.
import { store } from "../shell.js";

/** The company, and what people call its AI. A company that runs AIs of many makers has no name of its own for them.
 *  aiCompanies.ts holds the same names for the server, and a test keeps the two alike. */
export const COMPANIES = {
  anthropic: ["Anthropic", "Claude"], openai: ["OpenAI", "GPT"], gemini: ["Google", "Gemini"], mistral: ["Mistral", "Mistral"],
  deepseek: ["DeepSeek", "DeepSeek"], xai: ["xAI", "Grok"], groq: ["Groq"], openrouter: ["OpenRouter"], together: ["Together"],
  fireworks: ["Fireworks"]
};
/** Two AIs without a key: the ChatGPT plan that a person signed in with, and the small AI that the Mac app brings along. */
export const PLAN = "chatgpt", SMALL = "ondevice";
const OTHERS = { [PLAN]: ["OpenAI", "ChatGPT"], [SMALL]: ["Small AI", "Small AI"] };
/** Programs that run an AI on this computer. */
export const PROGRAMS = { ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", llamacpp: "llama.cpp" };
const KEPT = "amc-chat-ais", MOST = 24;

/** Some companies have a second door ("openai-responses"). It is the same company. */
const family = (id) => String(id).replace(/-(?:responses|audio)$/, "");
const company = ({ provider }) => COMPANIES[family(provider)] ?? OTHERS[provider];
/** AMC can also run on another computer than the one a person sits at. */
const HERE = /^(?:localhost\.?|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(globalThis.location?.hostname ?? "localhost") ? "this computer"
  : "the computer that runs AMC";

export const madeUp = ({ provider }) => provider === "stub";
export const onThisComputer = (ai) => madeUp(ai) || ai.provider === SMALL || Object.hasOwn(PROGRAMS, ai.provider);
let elsewhere = {};
/** The addresses that an owner of this workspace named instead of a company. From then on the address stands wherever the
 *  company stood: that is where the words and the key go. */
export const useAddresses = (providers) => { elsewhere = Object.fromEntries((providers ?? []).filter(({ address }) => address).map(({ id, address }) => [family(id), address])); };
export const companyOf = (ai) => PROGRAMS[ai.provider] ?? elsewhere[family(ai.provider)] ?? company(ai)?.[0] ?? ai.provider;
/** For a list of the AIs of one company: its name, also where another address answers for it. A program is only itself. */
export const houseName = (ai) => (!Object.hasOwn(PROGRAMS, ai.provider) && elsewhere[family(ai.provider)] ? `${company(ai)?.[0] ?? ai.provider} at ${companyOf(ai)}` : companyOf(ai));
/** The long name: which model it is. */
export const modelOf = (ai) => (madeUp(ai) ? "Made-up answers" : ai.name || ai.model || companyOf(ai));
let own = [];
/** The names that the person gave to AIs on Connections. They stand on pages only: nothing sends them to an AI. */
export const useNames = (order) => { own = (order ?? []).filter(({ called }) => called); };
export const calledOf = (ai) => (own.find((one) => same(one, ai)) ?? own.find((one) => alike(one, ai)))?.called ?? "";
/** The short name, at the head of an answer. */
export const nameOf = (ai) => calledOf(ai) || (company(ai)?.[1] ?? modelOf(ai));
/** Where somebody chooses between AIs: the own name, or which model it is. */
export const pickName = (ai) => calledOf(ai) || modelOf(ai);
/** True only when it is known that no word leaves the computer. */
export const stays = (ai) => madeUp(ai) || ai.provider === SMALL || (onThisComputer(ai) && ai.leaves === false);
/** AMC hands the words to a program on this computer, and nobody knows of a cloud behind it. "What leaves this computer" says the
 *  same (src/leaves/leaves.ts). Ollama has a cloud, so an AI of it about which Ollama says nothing does not count. */
export const staysHere = (ai) => stays(ai) || (onThisComputer(ai) && ai.leaves !== true && ai.provider !== "ollama");

/** What the server says about an AI: does it take pictures, a folder, a key? */
export const offerOf = (can, ai) => can.providers.find(({ id }) => id === ai?.provider);
export const PDF = "application/pdf";
/** The picture types that an AI takes, or an empty list. */
export const sees = (can, ai) => ((ai && ai.pictures !== false && offerOf(can, ai)?.input?.imageMimeTypes) || []).filter((type) => type !== PDF);
/** Does this AI read a PDF? AMC sends one as it is, so only some companies get it. */
export const readsPdf = (can, ai) => Boolean(ai && ai.pictures !== false && offerOf(can, ai)?.input?.imageMimeTypes.includes(PDF));
/** Does AMC take the words out of a PDF for this AI, because it gets none as it is? */
export const pdfAsWords = (can, ai) => Boolean(can.pdfWords && ai && !ai.helperId && offerOf(can, ai)?.input && !readsPdf(can, ai));
/** Why a PDF does not go to this AI, with the ones of this workspace that take it. */
export function noPdf(can, ai) {
  const ready = can.providers.filter(({ refused, credential, id }) => !refused && credential?.configured && readsPdf(can, { provider: id }));
  const names = [...new Set(ready.map(({ id }) => id === "openai-responses" ? "OpenAI Responses" : companyOf({ provider: id })))];
  return `${ai ? nameOf(ai) : "This AI"} gets no PDF from AMC. ${names.length > 0 ? `These of yours do: ${names.join(", ")}.` : "Claude, Gemini and OpenAI Responses do, with a key."}`;
}

/** OpenAI has two ways in. From GPT 5.4 on a new chat takes the newer one ("openai-responses"): there the newest GPT uses a
 *  folder and the web. openaiLevels.ts holds the same rule for the terminal, and a test keeps the two alike. */
function takesNewer({ provider, model }) {
  const [, major, minor = 0] = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model ?? "") ?? [];
  return provider === "openai" && (major > 5 || (Number(major) === 5 && minor >= 4));
}
/** Why a new chat with this AI has to take the older way here, or "". */
export function whyOlder(can, ai) {
  if (!ai || !takesNewer(ai)) return "";
  const by = offerOf(can, { provider: "openai-responses" })?.refused ? "The rules here allow"
    : offerOf(can, ai)?.olderOnly?.includes(ai.model) ? "The spending limit here names" : "";
  return by && `${by} only OpenAI's older way. Some of the newest GPT models cannot use a folder there.`;
}
/** The AI of a new chat. A chat that is open keeps its way (`now`: the AI that answers there), or it would be copied. */
export const forNew = (can, ai, now) => ai && takesNewer(ai) && !(now && same(ai, now)) && !whyOlder(can, ai)
  && offerOf(can, { provider: "openai-responses" }) ? { ...ai, provider: "openai-responses" } : ai;
/** OpenAI: "Chat Completions does not support function calling" with these two. openaiLevels.ts names them too. */
export const noFolderHere = ({ provider, model }) => provider === "openai" && /^gpt-6(?:-astra|\.1-sol)(?:-\d{4}-\d\d-\d\d)?$/.test(model ?? "");

/** One honest sentence: where the words of the next question go. */
export function goesTo(ai) {
  if (madeUp(ai)) return `No AI reads your words. They stay on ${HERE}.`;
  if (stays(ai)) return `Your words stay on ${HERE}.`;
  if (!onThisComputer(ai)) return `Your words go to ${companyOf(ai)}. The record stays on ${HERE}.`;
  return ai.leaves === null || ai.leaves === undefined ? `Your words go to ${companyOf(ai)} on ${HERE}.`
    : `This AI runs in the cloud of ${companyOf(ai)}. Your words go there. The record stays on ${HERE}.`;
}

/* ---- the choice ---- */

const isHelper = ai => ai?.helperId || ai?.provider === "codex" || ai?.provider === "helper-codex";
const fits = (ai) => !isHelper(ai) && typeof ai?.provider === "string" && (madeUp(ai) || ai.model === null || typeof ai.model === "string");

/** The AIs that this browser knows, the last chosen one first. Names only, never a key. */
export function recall() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT));
    return Array.isArray(kept) ? kept.filter(fits) : [];
  } catch {
    return []; // no storage in this window, or somebody changed it
  }
}

/** An AI that the person took out of the menu. It comes back when they choose it again. */
export const forgetAi = (ai) => store(KEPT, JSON.stringify(recall().filter((one) => !alike(one, ai))));

export const same = (one, two) => one.provider === two.provider && (madeUp(one) || (one.model ?? null) === (two.model ?? null));
/** The same AI, whichever of its company's ways it takes. For a person it is one. */
export const alike = (one, two) => same(one, two) || Boolean(one.model) && one.model === two.model && family(one.provider) === family(two.provider);

/**
 * Puts an AI in front of the others: a new chat begins with it. One that was chosen for a chat that is open already, or for a plan,
 * counts there alone (`forNext` false). This browser knows it from then on, behind the first one.
 * @param {{ helperId?: string, provider?: string, model?: string | null, name?: string, leaves?: boolean | null, pictures?: boolean | null, reads?: number | null }} chosen
 */
export function remember(chosen, forNext = true) {
  if (isHelper(chosen)) return chosen;
  const { provider, model = null, name = "", leaves = null, pictures = null, reads } = chosen;
  const ai = { provider, model, name, leaves, pictures, ...(Number.isInteger(reads) && Object.hasOwn(PROGRAMS, provider) && { reads }) };
  const [first] = recall(), others = recall().filter((one) => !same(one, ai));
  store(KEPT, JSON.stringify((forNext || !first || same(first, ai) ? [ai, ...others] : [first, ai, ...others.slice(1)]).slice(0, MOST)));
  return ai;
}

/** A program can change how much an AI holds. Refresh only the AIs it listed, without changing the person's order.
 * @param {{ provider: string, models: { id: string, reads?: number | null }[] | null }[]} programs
 * @returns {void}
 */
export function updateReads(programs) {
  const kept = recall();
  const next = kept.map(ai => {
    if (!Object.hasOwn(PROGRAMS, ai.provider)) return ai;
    const program = programs.find(({ provider }) => provider === ai.provider);
    const model = program?.models?.find(({ id }) => id === ai.model);
    if (!model) return ai;
    const reads = Number.isInteger(model.reads) && model.reads > 0 ? model.reads : undefined;
    return reads === ai.reads ? ai : { ...ai, reads };
  });
  if (next.some((ai, i) => ai !== kept[i])) store(KEPT, JSON.stringify(next));
}

/** The AIs that a person put in order on Connections, first one first. */
export const ordered = can => (can.start?.ais ?? []).filter(fits).map(known);

const NEXT = "amc-chat-next";
/** The AI that a person just chose on another page for the chat that comes next. */
export function keepNext(ai) {
  try {
    if (!isHelper(ai)) sessionStorage.setItem(NEXT, JSON.stringify({ provider: ai.provider, model: ai.model ?? null }));
  } catch { /* no storage in this window: the usual AI answers */ }
}
/** It is taken once. From then on the window keeps it like every other choice for a new chat (kept.js). */
export function takeNext() {
  try {
    const ai = JSON.parse(sessionStorage.getItem(NEXT));
    sessionStorage.removeItem(NEXT);
    return ai && fits(ai) ? known(ai) : null;
  } catch {
    return null;
  }
}

/**
 * What this browser knows about the AI of a chat or of an answer.
 * @param {{ helperId?: string, provider?: string, model?: string | null }} ai
 */
export const known = ({ provider, model = null, helperId }) => helperId ? { helperId, name: helperId === "codex" ? "Codex" : helperId }
  : recall().find((ai) => same(ai, { provider, model }))
  ?? { ...recall().find((ai) => model && ai.model === model && family(ai.provider) === family(provider)) ?? { model, name: "", leaves: null, pictures: null }, provider };

/* ---- the menu of a chat ---- */

/** Whether this AI can answer now, as far as this page knows. */
export function available(can, ai) {
  const offer = offerOf(can, ai);
  return offer && !offer.refused && (offer.local || offer.credential?.configured !== false)
    && (!ai.model || !offer.models || offer.models.some(model => model.id === ai.model));
}

/** These AIs as a new chat takes them, each one once, without the ones that cannot answer now. `now`: the AI of the open chat, which keeps
 *  its way to OpenAI. */
const fitting = (can, ais, now) => ais.map(ai => forNew(can, ai, now)).filter((ai, index, all) =>
  available(can, ai) && all.findIndex(one => same(one, ai)) === index);
/** The AIs of the order that can answer now. */
export const mine = (can, now) => fitting(can, ordered(can), now);
/** The menu: the AIs that the person chose for it, in their order, then the ones that answered in this browser before. Six, or all the own ones.
 *  Connections gives a line to each of them, so it hands in the order and the memory of the browser as they stand there. */
export const inMenu = (can, without, now = without, order = ordered(can), recalled = recall()) => {
  const own = fitting(can, order, now), before = fitting(can, [...recalled, ...order], now).filter(ai => !own.some(one => alike(one, ai)) && !(own.length > 0 && madeUp(ai)));
  return [...own, ...before].filter(ai => !without || !same(ai, without)).slice(0, Math.max(own.length, 6));
};
/** The AIs that can answer now: the ones that this browser knows, the last chosen one first, then the others of the order. */
export const usable = (can, now) => fitting(can, [...recall(), ...ordered(can)], now);
