// What an AI costs, how much it reads and when it ends: the small words under its name in "All AIs of …".
// `cost`, `reads` and `ends` come from the server (src/llm/modelFacts.ts). An AI without them gets no words.
import { html } from "../look/html.js";
import { onThisComputer } from "./ais.js";

const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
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

/** Only for the AIs of a list: there the server said something about each one, and be it that it knows no price. */
export function factsLine(ai) {
  if (ai.cost === undefined) return "";
  const { cost, reads, pictures, ends } = ai, known = cost && cost !== "old";
  const simple = [known && `${cents(cost.longAnswer)} for a long answer`, pictures && "reads pictures", end(ends)].filter(Boolean).join(", ");
  const price = known ? `${dollars(cost.reads)} in, ${dollars(cost.writes)} out for a million tokens${MORE[cost.more] ?? ""}.`
    : cost === "old" ? "AMC checked this price more than 90 days ago, so it shows none." : onThisComputer(ai) ? "" : "AMC does not know the price.";
  const more = [reads && `Reads ${reads.toLocaleString("en-US")} tokens at once.`, price].filter(Boolean).join(" ");
  return html`${simple && html`<br>${simple[0].toUpperCase() + simple.slice(1)}`}${more && html`<span class="pro"><br>${more}</span>`}`;
}

/** What holds for all prices of a list, once below it. */
export function pricesNote(ais) {
  const cost = ais.map((ai) => ai.cost).find((one) => one && one !== "old");
  return cost && html`<p class="pro">A long answer here is 2,000 tokens in and 1,000 out. In is what the AI reads, out is what it writes. AMC checked the prices on ${day(cost.asOf)} at ${new URL(cost.source).hostname}.</p>`;
}
