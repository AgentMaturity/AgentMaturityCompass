import { start } from "./look/frame.js";
import { apiNativeRequest } from "./api.js";
import { listPath } from "./make/switchOn.js";
import { onReturn, stale } from "./self/reads.js";
import { load, acts } from "./houseRules/acts.js";
import { view } from "./houseRules/view.js";

function mount(main, api) {
  if (api.state.signedOut) return;
  const pending = api.state.allowedAis?.waiting?.status === "PENDING";
  const votes = async safe => {
    const allowedAis = await apiNativeRequest(listPath).catch(() => null);
    if (!allowedAis || !safe() || JSON.stringify(allowedAis) === JSON.stringify(api.state.allowedAis)) return;
    // The frame keeps typed fields on redraw. Leave an unsaved checkbox alone too.
    if ([...main.querySelectorAll('input[type="checkbox"]')].some(box => box.checked !== box.defaultChecked)) return;
    api.draw({ allowedAis });
  };
  return onReturn(api, async (me, safe) => {
    const next = await load({ me });
    if (!safe()) return;
    if (!next.house) {
      api.draw({ message: stale(api.state.at), readOnly: true, problem: "Open the page again to make changes." });
    } else {
      if (next.digest && next.digest === api.state.digest && api.state.undo)
        Object.assign(next, { undo: api.state.undo, message: api.state.message });
      api.draw(next);
    }
  }, ["HOUSE_RULES_CHANGED", "USERS_CHANGED"], pending ? votes : undefined);
}

void start({ page: "house-rules", title: "House rules", place: "", load, render: view, acts, mount });
