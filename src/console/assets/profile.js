import { apiNativeRequest } from "./api.js";
import { start } from "./look/frame.js";
import { workspaceName } from "./look/places.js";
import { account } from "./self/facts.js";
import { onReturn, stale } from "./self/reads.js";
import { configured } from "./profile/facts.js";
import { acts, view } from "./profile/view.js";

const providers = () => apiNativeRequest("/api/v1/native-tasks/options").then(configured, () => null);

function mount(main, api) {
  if (api.state.signedOut) return;
  if (api.state.ais === undefined && account(api.me)) {
    void providers().then(ais => api.draw({ ais }));
  }
  const badge = main.querySelector(".y-badge");
  const turn = (event) => {
    if (document.documentElement.hasAttribute("data-calm") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    badge.style.setProperty("--tx", ((event.clientX / innerWidth - .5) * 9).toFixed(1));
    badge.style.setProperty("--ty", ((.5 - event.clientY / innerHeight) * 6).toFixed(1));
  };
  addEventListener("pointermove", turn, { passive: true });
  const leave = onReturn(api, async me => {
    const ais = account(me) ? await providers() : null;
    if (!ais && api.state.ais) return api.toast(stale(api.state.at), { stay: true });
    api.draw({ me, ais, at: Date.now() });
  });
  return () => {
    leave();
    removeEventListener("pointermove", turn);
  };
}

void start({ page: "profile", title: "Your profile", place: "", load: ({ me }) => ({ me, at: Date.now(), workspace: workspaceName() }), render: view, acts, mount });
