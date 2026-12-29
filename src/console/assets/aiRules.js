// What an AI may do in this folder. Everybody with an account reads it, and an owner switches a tool on or off.
import { start } from "./look/frame.js";
import { onReturn, stale } from "./self/reads.js";
import { acts, load } from "./aiRules/acts.js";
import { view } from "./aiRules/view.js";

function mount(_main, api) {
  if (api.state.signedOut) return;
  if (["#reach", "#checks", "#afterWeb", "#names", "#servers"].includes(location.hash)) document.getElementById(`which-${location.hash.slice(1)}`)?.scrollIntoView();
  return onReturn(api, async (me, safe) => {
    const next = await load({ me });
    if (safe()) api.draw(next.rules ? next : { message: stale(api.state.at), readOnly: true });
  }, ["HOUSE_RULES_CHANGED", "USERS_CHANGED"]);
}

void start({ page: "ai-rules", title: "What an AI may do", place: "", load, render: view, acts, mount });
