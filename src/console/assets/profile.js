import { apiGet, apiNativeRequest } from "./api.js";
import { start } from "./look/frame.js";
import { workspaceName } from "./look/places.js";
import { account, localStudio } from "./self/facts.js";
import { onReturn, stale } from "./self/reads.js";
import { configured } from "./profile/facts.js";
import { passwordNote } from "./profile/password.js";
import { acts, view } from "./profile/view.js";

const providers = () => apiNativeRequest("/api/v1/native-tasks/options").then(configured, () => null);

async function load({ me }) {
  const base = { me, remote: !localStudio(location), at: Date.now(), workspace: workspaceName() };
  if (!account(me)) return base;
  const [ais, sessions, about, used] = await Promise.all([
    providers(), apiGet("/auth/sessions").catch(() => null),
    apiNativeRequest("/api/v1/about-you").catch(() => null),
    apiNativeRequest("/api/v1/about-you/used").then(value => value.chats, () => null)
  ]);
  return { ...base, ais, sessions, about, used };
}

function mount(main, api) {
  if (api.state.signedOut) return;
  const badge = main.querySelector(".y-badge");
  const turn = (event) => {
    if (document.documentElement.hasAttribute("data-calm") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    badge.style.setProperty("--tx", ((event.clientX / innerWidth - .5) * 9).toFixed(1));
    badge.style.setProperty("--ty", ((.5 - event.clientY / innerHeight) * 6).toFixed(1));
  };
  addEventListener("pointermove", turn, { passive: true });
  const leave = onReturn(api, async (me, safe) => {
    const next = await load({ me });
    if (!safe()) return;
    if (!next.sessions && api.state.sessions) return api.toast(stale(api.state.at), { stay: true });
    api.draw(next);
  }, ["USERS_CHANGED", "SKILLS_CHANGED"]);
  return () => {
    leave();
    removeEventListener("pointermove", turn);
  };
}

void start({ page: "profile", title: "Your profile", place: "", load: async api => ({ ...await load(api), message: passwordNote() }), render: view, acts, mount });
