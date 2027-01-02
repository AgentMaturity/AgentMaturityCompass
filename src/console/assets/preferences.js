import { apiNativeRequest } from "./api.js";
import { chosenHere } from "./choices.js";
import { plainErrorText } from "./plainError.js";
import { themeChoice } from "./shell.js";
import { start } from "./look/frame.js";
import { onReturn, stale } from "./self/reads.js";
import { acts, changed, drawPart, followLook, open, readKept } from "./preferences/change.js";
import { nameOf } from "./preferences/rows.js";
import { EARLY } from "./preferences/parts.js";
import { asKept } from "./preferences/several.js";
import { over } from "./preferences/over.js";
import { placeAt, shown, view } from "./preferences/view.js";

const root = document.documentElement;
const choices = () => ({ theme: themeChoice(root.dataset), depth: root.dataset.depth });
const read = ({ load }, me) => load(me).catch(() => null);

async function load({ me }) {
  const [settings, kept, ...early] = await Promise.all([apiNativeRequest("/api/v1/settings"), me.thisComputer ? undefined : readKept(), ...EARLY.map((part) => read(part, me))]);
  const state = { me, view: settings, kept, data: Object.fromEntries(EARLY.map(({ id }, at) => [id, early[at]])), here: me.settings ? {} : chosenHere(), origin: location.origin, ...choices() };
  return { ...state, at: placeAt(state, location.hash), read: Date.now() };
}

/** The setting that the address names comes into view, also when only Pro shows it. */
function goTo(api) {
  const { one } = api.state.at;
  if (!one) return;
  const row = document.getElementById(`${nameOf(one)}-row`);
  if (row?.classList.contains("pro") && api.state.depth !== "pro") root.dataset.depth = "pro";
  row?.focus();
  row?.scrollIntoView({ block: "center" });
}

/** Each part reads its data when it comes on the screen for the first time. */
const asked = new Set(EARLY.map(({ id }) => id));
function readShown(api) {
  for (const part of [over, ...shown(api.state).parts]) {
    if (!part.load || asked.has(part.id)) continue;
    asked.add(part.id);
    void read(part, api.me).then((data) => api.draw({ data: { ...api.state.data, [part.id]: data && { ...api.state.data?.[part.id], ...data } } }));
  }
}

let went = "";
function mount(main, api) {
  if (api.state.signedOut) return undefined;
  const observer = new MutationObserver(() => {
    const { theme, depth } = api.state;
    api.set(choices());
    if (!api.state.saving && (theme !== api.state.theme || depth !== api.state.depth)) followLook(api);
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-theme-auto", "data-depth"] });
  api.set(choices());
  const typed = ({ target }) => { if (target.id === "set-find") { api.set({ typed: target.value }); drawPart(api); readShown(api); } };
  const chose = ({ target }) => { if (target.dataset?.setting) void changed(api, target)?.catch(error => { api.toast(plainErrorText(error), { stay: true }); asKept(target); api.draw(); }); };
  const moved = () => {
    open(api, { at: placeAt(api.state, location.hash), mine: false });
    if (api.state.at.one) return; // goTo went there
    const head = document.getElementById("set-head");
    head.focus({ preventScroll: true });
    head.scrollIntoView({ block: "nearest" });
  };
  // The address does not change when a person comes back from a search to the group where they were.
  const again = ({ target }) => { if (target.closest(".s-parts a")?.hash === location.hash) moved(); };
  // On a phone the groups stand in one line that slides, and a new drawing starts at its left end.
  const parts = main.querySelector(".s-parts"), now = parts?.querySelector("[aria-current]");
  if (now) parts.scrollLeft += now.getBoundingClientRect().left - parts.getBoundingClientRect().left - 16;
  main.addEventListener("click", again);
  main.addEventListener("input", typed);
  main.addEventListener("change", chose);
  addEventListener("hashchange", moved);
  if (went !== location.hash) { went = location.hash; goTo(api); }
  readShown(api);
  const leave = api.me?.thisComputer ? () => undefined : onReturn(api, async me => {
    const { parts } = shown(api.state);
    const [settings, kept, ...data] = await Promise.all([apiNativeRequest("/api/v1/settings").catch(() => null), readKept(), ...parts.map((part) => part.load ? read(part, me) : {})]);
    if (!settings || !kept || data.includes(null)) return api.toast(stale(api.state.read), { stay: true });
    asked.clear(); // the parts that are not on the screen read again when they come back
    for (const { id } of [...EARLY, ...parts]) asked.add(id);
    const early = Object.fromEntries(EARLY.map(({ id }) => [id, api.state.data[id]]));
    api.draw({ view: settings, kept, data: { ...early, ...Object.fromEntries(parts.map(({ id }, at) => [id, data[at]])) }, read: Date.now() });
  });
  return () => {
    leave();
    observer.disconnect();
    main.removeEventListener("click", again);
    main.removeEventListener("input", typed);
    main.removeEventListener("change", chose);
    removeEventListener("hashchange", moved);
  };
}

void start({ page: "settings", title: "Settings", place: "", acts, mount, render: view, load });
