// "Make this my usual AI": puts the AI that answers now in front of the order that a person keeps on Connections.
import { line } from "../look/kit.js";
import { alike, madeUp, nameOf, offerOf, pickName } from "./ais.js";
import { options, saveOrder } from "./server.js";

/** Only for a person with an account: AMC keeps the order there. */
export function usualLine({ can, ai }) {
  const { start } = can;
  if (!start || start.damaged || !ai?.model || ai.helperId || madeUp(ai) || offerOf(can, ai)?.refused || (start.ais[0] && alike(start.ais[0], ai))) return "";
  return line("check", "Make this my usual AI", { act: "usual", text: `${pickName(ai)} answers first in every new chat` });
}

export const acts = {
  async usual(_, __, api) {
    const { ai, can } = api.state;
    const first = (was) => saveOrder(was, [was.find(one => alike(one, ai)) ?? { provider: ai.provider, model: ai.model }, ...was.filter(one => !alike(one, ai))].slice(0, 40));
    const { order } = await first(can.start.ais).catch(async (error) => {
      if (error?.code !== "LIST_CHANGED") throw error;
      return first((await options()).start.ais); // another window changed the order. The wish of the person is the same
    });
    api.shut();
    api.draw({ can: { ...api.state.can, start: { ...can.start, ais: order } }, fresh: false });
    api.toast(`${nameOf(ai)} answers first in every new chat now. You can change the order on Connections.`);
  }
};
