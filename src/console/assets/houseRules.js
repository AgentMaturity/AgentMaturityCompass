import { start } from "./look/frame.js";
import { onReturn, stale } from "./self/reads.js";
import { load, lastSet, acts } from "./houseRules/acts.js";
import { view } from "./houseRules/view.js";

function mount(main, api) {
  if (api.state.signedOut) return;
  if (api.state.history === undefined) {
    const request = lastSet();
    api.set({ request, history: "Looking for the last rule set…" });
    void request.then(history => { if (api.state.request === request) api.draw({ history }); });
  }
  return onReturn(api, async () => {
    if (api.state.busy) return;
    const next = await load(api);
    if (!next.tools || !next.policy || (api.state.config && !next.config)) {
      api.draw({ message: stale(api.state.at), readOnly: true, problem: "Open the page again to make changes." });
    } else api.draw(next);
  });
}

void start({ page: "house-rules", title: "House rules", place: "", load, render: view, acts, mount });
