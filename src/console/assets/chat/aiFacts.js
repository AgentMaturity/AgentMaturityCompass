// What an AI costs, how much it reads and when it ends: the small words under its name in "All AIs of …".
// `cost`, `reads` and `ends` come from the server (src/llm/modelFacts.ts). An AI without them gets no words.
import { day as dayOf } from "../look/dates.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { companyOf, madeUp, nameOf, offerOf, onThisComputer, PLAN } from "./ais.js";

/** The company names a day and no moment, so it is the same day in every time zone. */
const day = (iso) => dayOf(`${iso.slice(0, 10)}T12:00`);
const dollars = (value) => "$" + value.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 4 });
const MORE = { long: ", more for very long texts", busy: ", more in busy hours" };

/** "about 3 cents for a long answer" */
function cents(value) {
  const whole = Math.round(value);
  return value < 1 ? "less than 1 cent" : `about ${whole} ${whole === 1 ? "cent" : "cents"}`;
}

function end(ends) {
  if (!ends) return "";
  if (ends === true) return "its company will switch it off";
  return `${ends < new Date().toISOString().slice(0, 10) ? "ended" : "ends"} on ${day(ends)}`;
}

/** The price that AMC knows for an AI, also when no list of its company was read. Null: it knows none. */
export const costOf = (can, ai) => offerOf(can, ai)?.costs?.[ai?.model] ?? null;

/** One sentence before the first answer: does it cost something, and about how much? */
export function payWords(ai, can) {
  if (!ai || madeUp(ai)) return "";
  if (ai.provider === PLAN) return "Your ChatGPT plan pays for it.";
  if (onThisComputer(ai)) return ai.leaves === true ? `${companyOf(ai)} says what that costs.` : "An answer costs nothing.";
  const cost = costOf(can, ai);
  return cost ? `A long answer costs ${cents(cost.longAnswer)}.` : `You pay ${companyOf(ai)} for each answer.`;
}

// The picker gets reads from the model list. The memory box gets the same advice from littleRoom in modelAbilities.ts.
const MORE_ROOM = {
  ollama: "Choose a model that can hold more.",
  lmstudio: "In LM Studio, load the model again with a context length of 16384 or more.",
  vllm: "Start vLLM again with --max-model-len 16384 or more.",
  llamacpp: "Start llama-server again with --ctx-size 16384 or more."
};
export const roomAdvice = ({ provider, reads }) => Object.hasOwn(MORE_ROOM, provider) && Number.isInteger(reads) && reads > 0 && reads < 8192
  ? `This AI holds only ${reads.toLocaleString("en-US")} tokens at once now, and AMC's own words and tools take about 3,000 of them. ${MORE_ROOM[provider]}` : "";

/** Only for the AIs of a list: there the server said something about each one, and be it that it knows no price. */
export function factsLine(ai) {
  if (ai.cost === undefined) return "";
  const { cost, reads, pictures, ends } = ai, known = cost && cost !== "old";
  const simple = [known ? `${cents(cost.longAnswer)} for a long answer` : !onThisComputer(ai) && ai.provider !== PLAN && "you pay for each answer", pictures && "reads pictures", end(ends)].filter(Boolean).join(", ");
  const price = known ? `${dollars(cost.reads)} in, ${dollars(cost.writes)} out for a million tokens${MORE[cost.more] ?? ""}.`
    : cost === "old" ? "AMC checked this price more than 90 days ago, so it shows none." : onThisComputer(ai) ? "" : "AMC does not know the price.";
  const advice = roomAdvice(ai), more = [!advice && reads && `Reads ${reads.toLocaleString("en-US")} tokens at once.`, price].filter(Boolean).join(" ");
  return html`${simple && html`<br>${simple[0].toUpperCase() + simple.slice(1)}`}${advice && html`<br>${advice}`}${more && html`<span class="pro"><br>${more}</span>`}`;
}

/** Which model was asked and which one its company says it was. AMC cannot check that name, and says whose word it is. */
export function answeredBy({ provider, model, answered }) {
  if (answered === undefined || madeUp({ provider })) return "";
  const company = companyOf({ provider });
  return `Asked: ${model}. ${answered === null ? `${company} did not say which one answered.` : `Answered: ${answered}. This is the name that ${company} gave.`}`;
}

const SOON = 60 * 86_400_000;
/** In a chat: one line when its AI ends within 60 days, or when its company says no day. `api.state` gives what AMC knows. */
export function endLine({ can, ai, readOnly }) {
  const ends = ai && !ai.helperId && offerOf(can, ai)?.ends?.[ai.model];
  return ends && !readOnly && (ends === true || Date.parse(ends) - Date.now() < SOON) && html`<p class="c-note" role="status">${ico("alert", 18)}<span>${
    endWarning({ ...ai, model: nameOf(ai), ends }).split(" Choose another AI")[0]}</span><button type="button" class="c-act" data-act="who">Choose another</button></p>`;
}

/** One sentence for a model that its company switches off, or did. */
export function endWarning({ provider, model, ends }) {
  if (!ends) return "";
  const company = companyOf({ provider }), gone = ends !== true && ends < new Date().toISOString().slice(0, 10);
  return ends === true ? `${company} will switch ${model} off. Choose another AI in time.`
    : gone ? `${company} switched ${model} off on ${day(ends)}. Choose another AI.` : `${company} switches ${model} off on ${day(ends)}. Choose another AI in time.`;
}

/** What holds for all prices of a list, once below it. */
export function pricesNote(ais) {
  const cost = ais.map((ai) => ai.cost).find((one) => one && one !== "old");
  return cost && html`<p class="pro">A long answer here is 2,000 tokens in and 1,000 out. In is what the AI reads, out is what it writes. AMC checked the prices on ${day(cost.asOf)} at ${new URL(cost.source).hostname}.</p>`;
}
