// "Make this my usual AI": puts the AI that answers now in front of the order that a person keeps on Connections.
import { line } from "../look/kit.js";
import { family, madeUp, modelOf, nameOf, offerOf, same } from "./ais.js";
import { saveOrder } from "./server.js";

/** Only for a person with an account: AMC keeps the order there. */
export function usualLine({ can, ai }) {
  const { start } = can;
  if (!start || start.damaged || !ai?.model || ai.helperId || madeUp(ai) || offerOf(can, ai)?.refused || (start.ais[0] && same(start.ais[0], ai))) return "";
  return line("check", "Make this my usual AI", { act: "usual", text: `${modelOf(ai)} answers first in every new chat` });
}

export const acts = {
  async usual(_, __, api) {
    const { ai, can } = api.state, was = can.start.ais;
    // The order holds one AI of each company, so another model takes the place of the old one.
    const is = [{ provider: ai.provider, model: ai.model }, ...was.filter(one => family(one.provider) !== family(ai.provider))].slice(0, 40);
    const { order } = await saveOrder(was, is);
    api.shut();
    api.draw({ can: { ...api.state.can, start: { ...can.start, ais: order } }, fresh: false });
    api.toast(`${nameOf(ai)} answers first in every new chat now. You can change the order on Connections.`);
  }
};
