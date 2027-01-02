// The cards of the eight products and A4, read from AMC once and kept in this page only. Reading measures nothing.
import { apiGet } from "../../api.js";
import { agent } from "../taskAddress.js";
import { STATES, surfaceOf } from "./words.js";

const FRESH = 60_000; // milliseconds: a second look at the menu does not ask again
const NOTHING = Object.freeze({ of: null, at: 0, cards: [] });
let kept = NOTHING, running = null, session = 0;

export const cardOf = (surface) => kept.of === agent() ? kept.cards.find((card) => card.surface === surface) : undefined;
export const forgetCards = () => { kept = NOTHING; running = null; session++; };

const address = (surface = "") => `/api/v1/surfaces${surface && `/${surface}`}?agentId=${encodeURIComponent(agent())}`;
/** What a page can show. A card in another shape is left out, so that it can not break the page. */
const whole = (card) => Boolean(surfaceOf(card?.surface) && Object.hasOwn(STATES, card.state)) && ["brief", "says", "page", "agentId"].every((name) => typeof card[name] === "string") && Array.isArray(card.facts) && Array.isArray(card.steps);

/** All nine, for the marks and the short answers. A failure leaves the names without marks. */
export function readCards() {
  const of = agent();
  if (kept.of === of && Date.now() - kept.at < FRESH) return Promise.resolve();
  if (running?.of === of) return running.work;
  const mine = { of };
  mine.work = apiGet(address()).then(({ data: { cards } }) => { if (running === mine) kept = { of, at: Date.now(), cards: cards.filter(whole) }; }, () => undefined)
    .finally(() => { if (running === mine) running = null; });
  running = mine;
  return mine.work;
}

/** One card, new from AMC. `chat`: what only the open chat knows. Shield tests its AI, and Enforce says whether it has helpers. */
export async function readCard(surface, forAi = false, { ai = null, helpers } = {}) {
  const asks = surface === "shield" && !forAi && ai?.model && !ai.helperId ? `&ai=${encodeURIComponent(`${ai.provider}/${ai.model}`)}` : surface === "enforce" && helpers !== undefined ? `&helpers=${helpers ? "on" : "off"}` : "";
  const of = agent(), opened = session, { data: { card } } = await apiGet(address(surface) + (forAi ? "&view=counts" : "") + asks);
  if (!whole(card) || card.surface !== surface || card.agentId !== of) throw new Error("AMC gave no card.");
  if (!forAi && opened === session && of === agent()) kept = { of, at: kept.of === of ? kept.at : 0, cards: [...(kept.of === of ? kept.cards : []).filter((one) => one.surface !== surface), card] };
  return card;
}
