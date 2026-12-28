import { apiGet, apiNativeRequest } from "./api.js";
import { start } from "./look/frame.js";
import { workspaceName } from "./look/places.js";
import { account, localStudio } from "./self/facts.js";
import { onReturn, stale } from "./self/reads.js";
import { configured } from "./profile/facts.js";
import { passwordNote } from "./profile/password.js";
import { acts, view } from "./profile/view.js";

/** What the page asks AMC for. The last two look at every chat and every AI, so they take longest. */
const PARTS = {
  sessions: () => apiGet("/auth/sessions"),
  about: () => apiNativeRequest("/api/v1/about-you"),
  used: async () => (await apiNativeRequest("/api/v1/about-you/used")).chats,
  ais: async () => configured(await apiNativeRequest("/api/v1/native-tasks/options"))
};
/** Asks for every part of an account at once. null: AMC could not read it. */
const reads = me => account(me) ? Object.entries(PARTS).map(([part, read]) =>
  read().then(value => ({ [part]: value ?? null }), () => ({ [part]: null }))) : [];
const known = me => ({ me, remote: !localStudio(location), at: Date.now(), workspace: workspaceName() });

/** The page stands at once, and each answer fills its own part. A late one does not count any more when all was read again (`at`). */
async function load(api) {
  const first = known(api.me);
  for (const answer of reads(api.me)) void answer.then(part => { if (api.state.at === first.at) api.draw(part); });
  return { ...first, message: passwordNote() };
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
    const next = Object.assign(known(me), ...await Promise.all(reads(me)));
    if (!safe()) return;
    if (!next.sessions && api.state.sessions) return api.toast(stale(api.state.at), { stay: true });
    api.draw(next);
  }, ["USERS_CHANGED", "SKILLS_CHANGED"]);
  return () => {
    leave();
    removeEventListener("pointermove", turn);
  };
}

void start({ page: "profile", title: "Your profile", place: "", load, render: view, acts, mount });
